#!/usr/bin/env node
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { mulberry32, shuffle } from "./warc.js";

const { values: options } = parseArgs({
	options: {
		candidates: { type: "string", default: "work/candidates.jsonl" },
		out: { type: "string", default: "manifest" },
		seed: { type: "string", default: "1" },
		bench: { type: "string", default: "100" },
		web: { type: "string", default: "2000" },
		validate: { type: "string", default: "20000" },
	},
});

const SIZE_LIMITS_KIB = [4, 16, 64, 256, 1024];

function stratum(page) {
	const limit = SIZE_LIMITS_KIB.find((kib) => page.bytes < kib * 1024);
	const size = limit ? `<${limit}k` : `>=${SIZE_LIMITS_KIB.at(-1)}k`;
	return `${size} ${page.utf8 ? "utf8" : "legacy"} ${page.doctype ? "doctype" : "no-doctype"} ${page.generator === "wordpress" ? "wordpress" : "other"}`;
}

function stratifiedSample(pages, wanted, random) {
	const count = Math.min(wanted, pages.length);
	const quotas = [...Map.groupBy(pages, stratum).values()].map((members) => {
		const exact = (count * members.length) / pages.length;
		return { members: shuffle([...members], random), exact, take: Math.floor(exact) };
	});
	const remaining = count - quotas.reduce((sum, quota) => sum + quota.take, 0);
	for (const quota of quotas.toSorted((a, b) => (b.exact % 1) - (a.exact % 1)).slice(0, remaining)) quota.take++;
	return quotas.flatMap((quota) => quota.members.slice(0, quota.take));
}

function summarise(label, pages) {
	const sizes = pages.map((page) => page.bytes).sort((a, b) => a - b);
	const percentileKib = (fraction) => Math.round(sizes[Math.round(fraction * (sizes.length - 1))] / 1024);
	const share = (predicate) => `${Math.round((pages.filter(predicate).length / pages.length) * 100)}%`;
	return [
		label,
		pages.length,
		percentileKib(0.1),
		percentileKib(0.5),
		percentileKib(0.9),
		Math.round(sizes.reduce((sum, bytes) => sum + bytes, 0) / 2 ** 20),
		share((page) => !page.utf8),
		share((page) => !page.doctype),
		share((page) => page.generator === "wordpress"),
		share((page) => page.tags.includes("svg")),
		share((page) => page.tags.includes("table")),
	];
}

const candidates = (await readFile(options.candidates, "utf8"))
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line));
const seen = new Set();
const unique = candidates.filter((page) => {
	if (seen.has(page.name) || seen.has(page.sha256)) return false;
	seen.add(page.name).add(page.sha256);
	return true;
});
const random = mulberry32(Number(options.seed));
const validate = shuffle([...unique], random).slice(0, Number(options.validate));
const web = stratifiedSample(validate, Number(options.web), random);
const bench = stratifiedSample(web, Number(options.bench), random);

await mkdir(options.out, { recursive: true });
for (const [tier, pages] of Object.entries({ bench, web, validate })) {
	const lines = pages.toSorted((a, b) => (a.name < b.name ? -1 : 1)).map((page) => JSON.stringify(page) + "\n");
	await writeFile(`${options.out}/${tier}.jsonl`, lines.join(""));
}

const header = ["set", "files", "p10 KiB", "p50 KiB", "p90 KiB", "total MiB", "legacy", "no doctype", "wordpress", "svg", "table"];
const rows = [
	summarise("candidates (one per host and body)", unique),
	summarise("validate", validate),
	summarise("web", web),
	summarise("bench", bench),
];
console.log([header, header.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n"));
