#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { readJsonl, sha256, writeAtomic } from "./warc.js";

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		manifest: { type: "string", default: "manifest" },
		cache: { type: "string", default: "cache" },
		out: { type: "string", default: "dist" },
	},
});
const tiers = positionals.length ? positionals : ["bench"];

const BLOCK = 512;
const GZIP_OS_UNKNOWN = 255;

function octal(value, width) {
	return value.toString(8).padStart(width - 1, "0") + "\0";
}

/** Splits a path into ustar's 155-byte prefix and 100-byte name fields. */
function splitPath(path) {
	if (Buffer.byteLength(path) <= 100) return ["", path];
	const slash = path.lastIndexOf("/");
	if (slash < 0) throw new Error(`${path}: too long for ustar`);
	const prefix = path.slice(0, slash);
	const name = path.slice(slash + 1);
	if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`${path}: too long for ustar`);
	return [prefix, name];
}

/** Builds a ustar entry with fixed owner, mode and mtime so equal inputs give byte-identical archives. */
function tarEntry(path, body) {
	const [prefix, name] = splitPath(path);
	const header = Buffer.alloc(BLOCK);
	header.write(name, 0);
	header.write(octal(0o644, 8), 100);
	header.write(octal(0, 8), 108);
	header.write(octal(0, 8), 116);
	header.write(octal(body.length, 12), 124);
	header.write(octal(0, 12), 136);
	header.write(" ".repeat(8), 148);
	header.write("0", 156);
	header.write("ustar\0", 257);
	header.write("00", 263);
	header.write(prefix, 345);
	const checksum = header.reduce((sum, byte) => sum + byte, 0);
	header.write(octal(checksum, 7) + " ", 148);
	const padding = Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK);
	return [header, body, padding];
}

async function readPage(page) {
	if (page.name.includes("/") || page.name.startsWith(".")) throw new Error(`${page.name}: not a safe file name`);
	const body = await readFile(`${options.cache}/${page.sha256}.html`);
	const actual = sha256(body);
	if (actual !== page.sha256) throw new Error(`${page.name}: sha256 is ${actual}, manifest has ${page.sha256}`);
	return body;
}

async function pack(tier) {
	const pages = (await readJsonl(`${options.manifest}/${tier}.jsonl`))
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
		.map((entry) => ({ ...entry, file: `pages/${entry.name}.html` }));
	const files = new Map([["pages.json", Buffer.from(JSON.stringify(pages, null, "\t") + "\n")]]);
	for (const page of pages) files.set(page.file, await readPage(page));

	const root = `html-corpus-${tier}`;
	const dir = `${options.out}/${root}`;
	await rm(dir, { recursive: true, force: true });
	await mkdir(`${dir}/pages`, { recursive: true });
	for (const [path, body] of files) await writeFile(`${dir}/${path}`, body);

	const tarball = Buffer.concat([...files].flatMap(([path, body]) => tarEntry(`${root}/${path}`, body)).concat(Buffer.alloc(BLOCK * 2)));
	const archive = gzipSync(tarball, { level: 9 });
	archive[9] = GZIP_OS_UNKNOWN;
	const archivePath = `${options.out}/${root}.tar.gz`;
	await writeAtomic(archivePath, archive);
	console.error(`${archivePath}: ${pages.length} pages, ${archive.length} bytes, sha256 ${sha256(archive)}`);
}

for (const tier of tiers) await pack(tier);
