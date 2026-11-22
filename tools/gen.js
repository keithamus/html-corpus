#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { mulberry32 } from "./warc.js";

const { values: options } = parseArgs({
	options: {
		out: { type: "string", default: "corpus/stress" },
		size: { type: "string", default: String(1024 * 1024) },
		seed: { type: "string", default: "1" },
	},
});

const DOCTYPE = "<!DOCTYPE html>";
const ELEMENTS = ("a abbr address area article aside b base bdi bdo blockquote body br button caption cite code col colgroup " +
	"dd details dialog div dl dt em embed fieldset figure footer form frameset h1 h2 h3 head header hr html i iframe img " +
	"input keygen label legend li link main math marquee menu meta nav nobr noembed noframes noscript object ol optgroup " +
	"option p param plaintext pre rb rp rt rtc ruby s script section select small span strike strong style sub summary " +
	"sup svg table tbody td template textarea tfoot th thead title tr tt u ul var wbr xmp image isindex").split(" ");
const REFERENCES = ["&amp;", "&lt;", "&gt;", "&quot;", "&nbsp;", "&copy;", "&amp", "&copy", "&not", "&notin;", "&notit;",
	"&CounterClockwiseContourIntegral;", "&NotNestedGreaterGreater;", "&ThickSpace;", "&#0;", "&#x110000;", "&#128;",
	"&#x9F;", "&#xD800;", "&#xFFFE;", "&#65;", "&#x1F600;", "&#99999999999;", "&#;", "&#x;", "&bogus;", "&", "&;", "&#X41"];
const WORDS = ["lorem", "ipsum", "dolor", "sit", "amet", "café", "naïve", "日本語", "漢字", "Ελληνικά", "русский", "😀", "👩‍💻", "العربية"];

function generator(random) {
	const pick = (items) => items[Math.floor(random() * items.length)];
	const integer = (max) => Math.floor(random() * max);
	const fill = (size, produce) => {
		const parts = [];
		for (let length = 0; length < size; ) {
			const part = produce();
			parts.push(part);
			length += part.length;
		}
		return parts.join("");
	};
	const words = (count) => Array.from({ length: count }, () => pick(WORDS)).join(" ");
	const attributes = (count) => Array.from({ length: count }, (_, i) => {
		const name = pick(["id", "class", "data-x", "href", "title", "style", "aria-label", "onclick", `x${i}`]);
		return pick([` ${name}="${words(2)}"`, ` ${name}='${words(1)}'`, ` ${name}=${pick(WORDS)}`, ` ${name}`]);
	}).join("");

	return {
		"deep-nesting": (size) => {
			const depth = Math.floor(size / 11);
			return `${DOCTYPE}<body>${"<div>".repeat(depth)}x${"</div>".repeat(depth)}`;
		},
		"formatting-reconstruction": (size) =>
			DOCTYPE + fill(size, () => `<p>${pick(["<b>", "<i>", "<u>", "<a href=#>", "<font color=red>", "<nobr>"])}${words(3)}`),
		"adoption-agency": (size) =>
			DOCTYPE + fill(size, () => pick([
				"<b><p>a</b>b</p>",
				"<a><div><a>x</a></div></a>",
				"<div><b><div><i>x</b>y</i></div></div>",
				"<b><i><u><s>x</b>y</i>z</u></s>",
				"<a><table><a>x</table></a>",
				"<p><b><i><u></p>x",
				"<div><b><b><b><b><b>x</div>",
				"<nobr><nobr>x</nobr>",
			])),
		"foster-parenting": (size) =>
			`${DOCTYPE}<table>` + fill(size, () => pick([
				`${words(2)}<div>${words(2)}</div>`,
				`<tr><td>${words(1)}</td>${words(1)}</tr>`,
				"<b>x<tr><td>y</b></td></tr>",
				"<tbody><form><input type=hidden><input></form>",
				"<caption>c</caption><tr><td><table><tr><td>nested</table></td></tr>",
				"<script>s</script><style>t</style><template>u</template>",
			])) + "</table>",
		tables: (size) =>
			`${DOCTYPE}<table><thead><tr>${"<th>head".repeat(20)}<tbody>` +
			fill(size, () => `<tr>${Array.from({ length: 20 }, () => `<td>${words(2)}`).join("")}`) + "</table>",
		"implied-end-tags": (size) =>
			DOCTYPE + fill(size, () => pick([
				`<ul><li>${words(2)}<li>${words(2)}<li>${words(2)}</ul>`,
				`<dl><dt>${words(1)}<dd>${words(3)}<dt>${words(1)}<dd>${words(3)}</dl>`,
				"<select><option>a<optgroup label=g><option>b<option>c</select>",
				`<p>${words(4)}<p>${words(4)}<div>${words(2)}</div>`,
				"<ruby>x<rp>(<rt>y<rp>)<rb>z<rtc>w</ruby>",
				`<h1>a<h2>b</h1>c</h2>`,
			])),
		"character-references": (size) =>
			DOCTYPE + fill(size, () => random() < 0.8
				? `${pick(REFERENCES)}${pick([" ", "", "x", "="])}`
				: `<a href="?a=1${pick(REFERENCES)}b=2" title=${pick(REFERENCES)}x>${pick(REFERENCES)}</a>`),
		attributes: (size) =>
			`${DOCTYPE}<div data-huge="${"x".repeat(Math.floor(size / 4))}">` +
			fill(size * 0.75, () => `<span${attributes(10 + integer(40))}>${words(1)}</span>`),
		"long-text": (size) => `${DOCTYPE}<p>` + fill(size, () => words(16) + "\n"),
		comments: (size) =>
			DOCTYPE + fill(size, () => pick([
				`<!-- ${words(3)} -->`, "<!---->", "<!-->", "<!--->", "<!-- -- -->", "<!--!>", "<!-- x --!>", "<!--<!-- x -->",
				"<?xml version=1.0?>", "</ bogus>", "<!bogus>", "<![CDATA[x]]>", "<svg><![CDATA[a<b]]></svg>", "</>", "<!-- unterminated",
			]) + words(1)),
		"raw-text": (size) =>
			DOCTYPE + fill(size, () => pick([
				"<script><!--<script>document.write('</script>')</script>--></script>",
				"<script>if (a<b && c>d) {}</scriptx></script>",
				"<script><!-- x --></script>",
				"<style>a::after{content:'</sty'}</style>",
				"<textarea>&amp; <b>not bold</b></textareax></textarea>",
				"<title>&lt;title&gt; &amp</title>",
				"<xmp><b>x</b></xmp>",
				"<noscript><p>y</p></noscript>",
				"<iframe><p>z</p></iframe>",
				"<noembed><p></noembed>",
			])) + "<plaintext></plaintext><b>",
		"control-characters": (size) =>
			DOCTYPE + fill(size, () => {
				const control = pick(["\0", "\r\n", "\r", "\f", "\v", "\u0080", "\u009F", "\uFFFE", "\uFDD0", "\u0001"]);
				return pick([
					`<p>${words(2)}${control}${words(1)}</p>`,
					`<di${control}v>x</div>`,
					`<a hr${control}ef="${control}">x</a>`,
					`<!--${control}-->`,
					`<script>${control}</script>`,
					`<textarea>${control}</textarea>`,
				]);
			}),
		"foreign-content": (size) =>
			DOCTYPE + fill(size, () => pick([
				'<svg viewbox="0 0 10 10" preserveaspectratio=none><lineargradient gradientunits=x><stop/></lineargradient><clippath/><foreignobject><div>html</div></foreignobject></svg>',
				'<math definitionurl=x><mi>x</mi><annotation-xml encoding="text/html"><div>y</div></annotation-xml></math>',
				"<svg><p>breakout</p></svg>",
				"<svg><font color=red>breakout</font></svg>",
				"<svg><desc><div>html</div></desc><title><b>t</b></title></svg>",
				"<math><mi><b>x</b></mi><mglyph/><malignmark/></math>",
				'<svg xlink:href=x xml:lang=en xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href=#y/><script>1<2</script></svg>',
				"<table><svg><tr><td>x</td></tr></svg></table>",
			])),
		"token-soup": (size) =>
			fill(size, () => {
				const tag = pick(ELEMENTS);
				return pick([
					() => `<${tag}${attributes(integer(4))}>`,
					() => `</${tag}>`,
					() => words(1 + integer(5)),
					() => pick(REFERENCES),
					() => `<!-- ${words(1)} -->`,
					() => pick(["<", "</", "<!", "&", ">", "<a b=", "<a/b>", "<!DOCTYPE html>", "<html lang=x>", "<body x>", "<br/>", "</br>", "</p>"]),
				])();
			}),
	};
}

const size = Number(options.size);
await mkdir(options.out, { recursive: true });
for (const [name, generate] of Object.entries(generator(mulberry32(Number(options.seed))))) {
	await writeFile(`${options.out}/${name}.html`, generate(size));
}
console.error(`wrote stress documents to ${options.out}`);
