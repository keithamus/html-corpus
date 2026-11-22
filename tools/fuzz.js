#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { mulberry32 } from "./warc.js";

const { values: options } = parseArgs({
	options: {
		manifest: { type: "string", default: "manifest/validate.jsonl" },
		cache: { type: "string", default: "cache" },
		out: { type: "string", default: "corpus/fuzz" },
		min: { type: "string", default: "128" },
		max: { type: "string", default: String(16 * 1024) },
		seed: { type: "string", default: "1" },
	},
});

const TOKENS = [
	"<!DOCTYPE html>", "<html>", "</html>", "<head>", "</head>", "<body>", "</body>", "<frameset>", "<table>", "</table>",
	"<tbody>", "<tr>", "</tr>", "<td>", "</td>", "<caption>", "<colgroup>", "<select>", "</select>", "<option>",
	"<template>", "</template>", "<svg>", "</svg>", "<math>", "</math>", "<foreignObject>", "<annotation-xml encoding=text/html>",
	"<p>", "</p>", "<b>", "</b>", "<a href=#>", "</a>", "<nobr>", "<form>", "</form>", "<li>", "<dd>", "<button>",
	"<textarea>", "<script>", "</script>", "<style>", "</style>", "<title>", "<xmp>", "<noscript>", "<iframe>", "<plaintext>",
	"<!--", "-->", "--!>", "<![CDATA[", "]]>", "<", "</", "<!", "&", "&amp", "&#x", "\0", "\r", "\f", '"', "'", "=", "/>", ">",
].map((token) => Buffer.from(token));

const random = mulberry32(Number(options.seed));
const integer = (max) => Math.floor(random() * max);
const pick = (items) => items[integer(items.length)];
const min = Number(options.min);
const max = Number(options.max);
const targetSize = () => Math.round(min * (max / min) ** random());

/** Steps back from `i` until it no longer splits a UTF-8 sequence. */
function charBoundary(buf, i) {
	while (i > 0 && (buf[i] & 0xc0) === 0x80) i--;
	return i;
}

/** A run of `page` near `size` bytes, starting at a `<` and ending before one, unless the page is smaller. */
function slice(page, size, from = integer(Math.max(1, page.length - size))) {
	const start = from === 0 ? 0 : Math.max(0, page.indexOf("<", from));
	if (start + size >= page.length) return page.subarray(start);
	const before = page.lastIndexOf("<", start + size);
	return page.subarray(start, before > start ? before : charBoundary(page, start + size));
}

function chunks(doc) {
	const parts = [];
	let start = 0;
	for (let i = doc.indexOf("<", 1); i !== -1; i = doc.indexOf("<", i + 1)) {
		parts.push(doc.subarray(start, i));
		start = i;
	}
	parts.push(doc.subarray(start));
	return parts;
}

const MUTATIONS = [
	(parts, i) => parts.splice(i, 1),
	(parts, i) => parts.splice(i, 0, parts[i]),
	(parts, i) => parts.splice(integer(parts.length), 0, ...parts.splice(i, 1)),
	(parts, i) => parts.splice(i, 0, pick(TOKENS)),
	(parts, i) => (parts[i] = parts[i].subarray(0, charBoundary(parts[i], integer(parts[i].length)))),
];

function mutate(doc) {
	const parts = chunks(doc);
	const count = 1 + integer(8);
	for (let n = 0; n < count && parts.length; n++) pick(MUTATIONS)(parts, integer(parts.length));
	return Buffer.concat(parts);
}

async function load(page) {
	const path = `${options.cache}/${page.sha256}.html`;
	try {
		return await readFile(path);
	} catch (error) {
		if (error.code === "ENOENT") throw new Error(`${path} is missing, run \`mise run fetch -- validate\` first`);
		throw error;
	}
}

const pages = (await readFile(options.manifest, "utf8"))
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line))
	.filter((page) => page.utf8);

await rm(options.out, { recursive: true, force: true });
await mkdir(options.out, { recursive: true });
let files = 0;
let total = 0;
for (const page of pages) {
	const body = await load(page);
	const size = targetSize();
	const kind = pick(["slice", "slice", "head", "splice"]);
	let doc;
	if (kind === "head") doc = slice(body, size, 0);
	else if (kind === "slice") doc = slice(body, size);
	else doc = Buffer.concat([slice(body, size >> 1), slice(await load(pick(pages)), size - (size >> 1))]);
	if (random() < 0.5) doc = mutate(doc);
	if (doc.length > max) doc = doc.subarray(0, charBoundary(doc, max));
	if (!doc.length) continue;
	files++;
	total += doc.length;
	await writeFile(`${options.out}/${page.name}.html`, doc);
}
console.error(`${options.out}: ${files} files, ${(total / 2 ** 20).toFixed(1)} MiB`);
