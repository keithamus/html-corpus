#!/usr/bin/env node
import { isUtf8 } from "node:buffer";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import {
	CC_DATA,
	get,
	size,
	members,
	inflatePrefix,
	resync,
	parseResponse,
	fetchMember,
	sha256,
	mulberry32,
	shuffle,
	pool,
	writeAtomic,
} from "./warc.js";

const { values: options } = parseArgs({
	options: {
		crawl: { type: "string" },
		files: { type: "string", default: "1000" },
		chunk: { type: "string", default: String(1024 * 1024) },
		seed: { type: "string", default: "1" },
		concurrency: { type: "string", default: "8" },
		out: { type: "string", default: "work/candidates.jsonl" },
		cache: { type: "string", default: "cache" },
	},
});
if (!options.crawl) throw new Error("--crawl is required, e.g. --crawl CC-MAIN-2026-43");

const GENERATORS = [
	["wordpress", /wp-content\/|wp-includes\//],
	["nextjs", /__NEXT_DATA__|\/_next\/static\//],
	["nuxt", /__NUXT__|\/_nuxt\//],
	["shopify", /cdn\.shopify\.com/],
	["wix", /static\.wixstatic\.com|static\.parastorage\.com/],
	["squarespace", /static1\.squarespace\.com/],
	["drupal", /\/sites\/default\/files\/|Drupal\.settings|drupal-settings-json/],
	["joomla", /\/media\/jui\/|content="Joomla/],
];
const TAGS = ["svg", "math", "table", "template", "iframe", "frameset"];

function encodingFor(label) {
	try {
		return new TextDecoder(label).encoding;
	} catch {
		return null;
	}
}

function declaredEncoding(body, contentType) {
	if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return "utf-8";
	if (body[0] === 0xfe && body[1] === 0xff) return "utf-16be";
	if (body[0] === 0xff && body[1] === 0xfe) return "utf-16le";
	const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType ?? "");
	const headerEncoding = fromHeader && encodingFor(fromHeader[1]);
	if (headerEncoding) return headerEncoding;
	const prescan = body.subarray(0, 1024).toString("latin1");
	const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(prescan);
	return (fromMeta && encodingFor(fromMeta[1])) ?? null;
}

function describe(body, contentType) {
	const text = body.toString("latin1");
	let scriptBytes = 0;
	for (const match of text.matchAll(/<script\b[\s\S]*?<\/script\s*>/gi)) scriptBytes += match[0].length;
	return {
		bytes: body.length,
		charset: declaredEncoding(body, contentType),
		utf8: isUtf8(body),
		doctype: /^(?:\s|<!--[\s\S]*?-->)*<!doctype/i.test(text.slice(text.startsWith("\u00EF\u00BB\u00BF") ? 3 : 0, 4096)),
		generator: GENERATORS.find(([, pattern]) => pattern.test(text))?.[0] ?? "other",
		script: Math.round((scriptBytes / Math.max(body.length, 1)) * 1000) / 1000,
		tags: TAGS.filter((tag) => new RegExp(`<${tag}[\\s>/]`, "i").test(text)),
	};
}

function isHtmlResponse(warc, http = {}) {
	return (
		warc["warc-type"] === "response" &&
		!warc["warc-truncated"] &&
		/html/i.test(warc["warc-identified-payload-type"] ?? http["content-type"] ?? "")
	);
}

async function sampleFile(path, fraction, chunk) {
	const url = CC_DATA + path;
	const total = await size(url);
	const windowStart = Math.floor(fraction * (total + chunk - 1)) - (chunk - 1);
	const rangeStart = Math.max(windowStart, 0);
	const buf = await get(url, [rangeStart, Math.min(windowStart + chunk, total) - 1]);
	const first = resync(buf);
	if (first < 0) return [];

	const records = [];
	let next = first;
	for (const member of members(buf, first)) {
		records.push({ offset: rangeStart + member.offset, length: member.length, data: member.data });
		next = member.offset + member.length;
	}
	if (next < buf.length) {
		const { warc } = parseResponse(inflatePrefix(buf, next) ?? Buffer.alloc(0));
		if (!warc["warc-type"] || isHtmlResponse(warc, { "content-type": "html" })) {
			const member = await fetchMember(url, rangeStart + next);
			records.push({ offset: rangeStart + next, length: member.length, data: member.data });
		}
	}

	const found = [];
	for (const record of records) {
		const { warc, status, http, body } = parseResponse(record.data);
		if (!body || status !== 200 || !isHtmlResponse(warc, http)) continue;
		const target = warc["warc-target-uri"];
		const hash = sha256(body);
		const cached = `${options.cache}/${hash}.html`;
		await access(cached).catch((error) => {
			if (error.code !== "ENOENT") throw error;
			return writeAtomic(cached, body);
		});
		found.push({
			name: new URL(target).hostname.replace(/[^a-z0-9.-]/gi, "_"),
			url: target,
			source: { warc: path, offset: record.offset, length: record.length },
			sha256: hash,
			...describe(body, http["content-type"]),
		});
	}
	return found;
}

const random = mulberry32(Number(options.seed));
const paths = gunzipSync(await get(`${CC_DATA}crawl-data/${options.crawl}/warc.paths.gz`)).toString().trim().split("\n");
const picks = shuffle(paths, random)
	.slice(0, Number(options.files))
	.map((path) => ({ path, fraction: random() }));
const chunk = Number(options.chunk);
const windows = `${dirname(options.out)}/windows`;
const toolHash = sha256(Buffer.concat([await readFile(new URL(import.meta.url)), await readFile(new URL("./warc.mjs", import.meta.url))]));

async function sampleWindow(path, fraction) {
	const saved = `${windows}/${sha256(JSON.stringify([toolHash, path, fraction, chunk]))}.json`;
	try {
		return JSON.parse(await readFile(saved, "utf8"));
	} catch (error) {
		if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
	}
	const found = await sampleFile(path, fraction, chunk);
	await writeAtomic(saved, JSON.stringify(found));
	return found;
}

await mkdir(options.cache, { recursive: true });
await mkdir(windows, { recursive: true });

const results = new Array(picks.length);
const failures = [];
let done = 0;
let pages = 0;
await pool(picks, Number(options.concurrency), async ({ path, fraction }, index) => {
	if (failures.length) return;
	try {
		results[index] = await sampleWindow(path, fraction);
		pages += results[index].length;
	} catch (error) {
		failures.push(`${path}: ${error.message}`);
	}
	console.error(`${++done}/${picks.length} files, ${pages} pages`);
});
if (failures.length) {
	console.error(failures.join("\n"));
	console.error(`stopped after ${failures.length} failed files; ${options.out} not written. Rerun to retry; finished windows are kept in ${windows}`);
	process.exit(1);
}

await writeFile(options.out, results.flat().map((page) => JSON.stringify(page) + "\n").join(""));
console.error(`wrote ${pages} candidates from ${options.crawl} to ${options.out}`);
