import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { constants, inflateRawSync } from "node:zlib";

export const CC_DATA = "https://data.commoncrawl.org/";
const USER_AGENT = "html-corpus/0.1";
const ATTEMPTS = 8;
const REQUEST_TIMEOUT_MS = 120_000;
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b, 0x08]);

async function request(url, init, expectedStatus) {
	for (let attempt = 1; ; attempt++) {
		let reason;
		try {
			const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
			const res = await fetch(url, { ...init, signal, headers: { "user-agent": USER_AGENT, ...init.headers } });
			if (res.status === expectedStatus) return { headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
			await res.body?.cancel();
			reason = `${res.status} ${res.statusText}`;
			if (![403, 429].includes(res.status) && res.status < 500) attempt = ATTEMPTS;
		} catch (error) {
			reason = error.cause?.message ?? error.message;
		}
		if (attempt >= ATTEMPTS) throw new Error(`${init.method ?? "GET"} ${url}: ${reason}`);
		await sleep(1000 * 2 ** attempt * (0.5 + Math.random()));
	}
}

export async function get(url, range) {
	if (!range) return (await request(url, {}, 200)).body;
	return (await request(url, { headers: { range: `bytes=${range[0]}-${range[1]}` } }, 206)).body;
}

export async function size(url) {
	const { headers } = await request(url, { method: "HEAD" }, 200);
	const length = Number(headers.get("content-length"));
	if (!(length > 0)) throw new Error(`HEAD ${url}: no content-length`);
	return length;
}

function gzipHeaderLength(buf, i) {
	if (buf.length < i + 10 || buf.compare(GZIP_MAGIC, 0, 3, i, i + 3) !== 0) return -1;
	const flags = buf[i + 3];
	let cursor = i + 10;
	if (flags & 0x04) {
		if (buf.length < cursor + 2) return -1;
		cursor += 2 + buf.readUInt16LE(cursor);
	}
	for (const flag of [0x08, 0x10]) {
		if (flags & flag) {
			cursor = buf.indexOf(0, cursor) + 1;
			if (cursor === 0) return -1;
		}
	}
	if (flags & 0x02) cursor += 2;
	return cursor > buf.length ? -1 : cursor - i;
}

/** Yields each complete gzip member of `buf` from `start`, stopping at the first incomplete or invalid one. */
export function* members(buf, start = 0) {
	let i = start;
	while (i < buf.length) {
		const header = gzipHeaderLength(buf, i);
		if (header < 0) return;
		let inflated;
		try {
			inflated = inflateRawSync(buf.subarray(i + header), { info: true });
		} catch {
			return;
		}
		const length = header + inflated.engine.bytesWritten + 8;
		if (i + length > buf.length) return;
		yield { offset: i, length, data: inflated.buffer };
		i += length;
	}
}

/** Inflates as much of the gzip member at `i` as `buf` holds, or returns null when no member starts there. */
export function inflatePrefix(buf, i) {
	const header = gzipHeaderLength(buf, i);
	if (header < 0) return null;
	try {
		return inflateRawSync(buf.subarray(i + header), { finishFlush: constants.Z_SYNC_FLUSH });
	} catch {
		return null;
	}
}

/** Finds the offset of the first WARC record boundary in `buf`, whether or not the record ends inside `buf`. */
export function resync(buf) {
	for (let i = buf.indexOf(GZIP_MAGIC); i >= 0; i = buf.indexOf(GZIP_MAGIC, i + 1)) {
		const prefix = inflatePrefix(buf.subarray(i, i + 64 * 1024), 0);
		if (prefix?.subarray(0, 7).toString("latin1") === "WARC/1.") return i;
	}
	return -1;
}

function parseHeaders(text) {
	const headers = {};
	for (const line of text.split("\r\n")) {
		const colon = line.indexOf(":");
		if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
	}
	return headers;
}

/** Splits a WARC response record into its WARC headers, HTTP status, HTTP headers, and payload. */
export function parseResponse(data) {
	const warcEnd = data.indexOf("\r\n\r\n");
	if (warcEnd < 0) return { warc: {} };
	const warc = parseHeaders(data.subarray(0, warcEnd).toString("latin1"));
	if (warc["warc-type"] !== "response") return { warc };
	const block = data.subarray(warcEnd + 4, warcEnd + 4 + Number(warc["content-length"]));
	const httpEnd = block.indexOf("\r\n\r\n");
	if (httpEnd < 0) return { warc };
	const head = block.subarray(0, httpEnd).toString("latin1");
	const status = Number(/^\S+ +(\d{3})/.exec(head)?.[1]);
	return { warc, status, http: parseHeaders(head), body: block.subarray(httpEnd + 4) };
}

export async function fetchRecordBody({ warc, offset, length }) {
	const buf = await get(CC_DATA + warc, [offset, offset + length - 1]);
	const member = members(buf).next().value;
	if (!member) throw new Error(`${warc}@${offset}: not a gzip member`);
	return parseResponse(member.data).body;
}

/** Fetches the complete gzip member starting at `offset`, reading further into the file until it ends. */
export async function fetchMember(url, offset) {
	for (const length of [2 ** 18, 2 ** 21, 2 ** 23, 2 ** 25]) {
		const buf = await get(url, [offset, offset + length - 1]);
		const member = members(buf).next().value;
		if (member) return member;
		if (buf.length < length) break;
	}
	throw new Error(`${url}@${offset}: no complete gzip member`);
}

/** Writes `body` to `path` through a uniquely named temporary file, so readers never see a partial file. */
export async function writeAtomic(path, body) {
	const part = `${path}.${randomUUID()}.part`;
	await writeFile(part, body);
	await rename(part, path);
}

export function sha256(buf) {
	return createHash("sha256").update(buf).digest("hex");
}

/** Reads a JSON Lines file into an array of parsed values. */
export async function readJsonl(path) {
	const text = await readFile(path, "utf8");
	return text
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
}

/** Deterministic PRNG returning floats in [0, 1). */
export function mulberry32(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let mixed = state;
		mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
	};
}

export function shuffle(items, random) {
	for (let i = items.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[items[i], items[j]] = [items[j], items[i]];
	}
	return items;
}

export async function pool(items, concurrency, fn) {
	let next = 0;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (next < items.length) {
			const index = next++;
			await fn(items[index], index);
		}
	});
	await Promise.all(workers);
}
