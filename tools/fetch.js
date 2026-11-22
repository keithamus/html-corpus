#!/usr/bin/env node
import { link, mkdir, readFile, rm } from "node:fs/promises";
import { parseArgs } from "node:util";
import { get, fetchRecordBody, sha256, pool, writeAtomic } from "./warc.js";

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		manifest: { type: "string", default: "manifest" },
		cache: { type: "string", default: "cache" },
		out: { type: "string", default: "corpus" },
		concurrency: { type: "string", default: "16" },
	},
});
const tiers = positionals.length ? positionals : ["bench", "web", "validate", "vendored"];

async function isCached(path, hash) {
	try {
		return sha256(await readFile(path)) === hash;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

async function readManifest(tier) {
	const text = await readFile(`${options.manifest}/${tier}.jsonl`, "utf8");
	return text
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
}

async function cache(entry) {
	const path = `${options.cache}/${entry.sha256}.html`;
	if (await isCached(path, entry.sha256)) return;
	const body = entry.source ? await fetchRecordBody(entry.source) : await get(entry.url);
	const actual = sha256(body);
	if (actual !== entry.sha256) throw new Error(`sha256 is ${actual}, manifest has ${entry.sha256}`);
	await writeAtomic(path, body);
}

const manifests = new Map();
for (const tier of tiers) manifests.set(tier, await readManifest(tier));
const entries = [...new Map([...manifests.values()].flat().map((entry) => [entry.sha256, entry])).values()];

await mkdir(options.cache, { recursive: true });
const failures = [];
let done = 0;
await pool(entries, Number(options.concurrency), async (entry) => {
	if (failures.length) return;
	try {
		await cache(entry);
	} catch (error) {
		failures.push(`${entry.name}: ${error.message}`);
	}
	if (++done % 500 === 0 || done === entries.length) console.error(`${done}/${entries.length} cached`);
});
if (failures.length) {
	console.error(failures.join("\n"));
	console.error(`stopped after ${failures.length} failed files; ${options.out}/ left untouched`);
	process.exit(1);
}

for (const [tier, manifest] of manifests) {
	const dir = `${options.out}/${tier}`;
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	for (const entry of manifest) await link(`${options.cache}/${entry.sha256}.html`, `${dir}/${entry.name}.html`);
	console.error(`${dir}: ${manifest.length} files`);
}
