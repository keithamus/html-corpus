# html-corpus

HTML documents for benchmarking and validating HTML parsers, mostly pages
sampled at random from [Common Crawl], with some other tiers tailored for
specific use cases such as benchmarking.

This repository holds manifests and scripts for producing `.html` files. Each
entry points at a byte range of an immutable Common Crawl WARC file and carries
the page's sha256, so every checkout can rebuild a byte-for-byte corpus without
redistributing anyone's content.

## Usage

```sh
mise run corpus          # every tier, ~3.6 GB
mise run fetch -- bench  # one tier
```

This fills `corpus/<tier>/<name>.html` with hard links into the
content-addressed `cache/`. These files must not be edited in place, otherwise
the cache is invalidated. `fetch` re-hashes every cached file and downloads it
again on a mismatch, in case this happens. Files are the raw response bytes in
whatever encoding the server sent, which may not be utf-8. They should be read
as bytes and decoded with whatever the manifest's `charset` suggests, or the
HTML encoding sniffing algorithm.

Each tier in the corpus represents a useful subset of the entire corpus, and can
be fetched individually to cater to different use cases, for example `bench` is
a small 17 MiB susbet of `web` that can be useful to check comparative
performance, while `validate` is the largest individual set. `./tools/gen.mjs`
will specifically generate contrived pages - this is the `stress` set.

| Tier       |  Files |    Size | For                                                           |
| ---------- | -----: | ------: | ------------------------------------------------------------- |
| `bench`    |    100 |  17 MiB | per-file benchmarks                                           |
| `web`      |  2,000 | 346 MiB | whole-corpus throughput                                       |
| `validate` | 20,000 | 3.3 GiB | differential testing, source for `fuzz`                       |
| `vendored` |      3 |  16 MiB | Speedometer 3's big DOM and editor text, the WHATWG HTML spec |
| `stress`   |     14 |  16 MiB | generated worst cases, e.g. 95k nested `<div>`s               |
| `fuzz`     | 19,269 |  51 MiB | fuzzer seeds and differential tests cut from `validate`       |

## Fuzz

Fuzzers make poor use of whole pages: half the `validate` pages are over 99 KiB,
and every mutation of a large input is slow. `mise run fuzz` writes up to one
small file per UTF-8 `validate` page into `corpus/fuzz/`, with a target size
chosen log-uniformly from 128 B to 16 KiB. Each file is a window from the middle
of the page, the start of the page, or two windows from different pages joined
together. Windows mostly start at a `<` and end before one, and never split a
character, so the output stays valid UTF-8 and keeps the page's real markup.
Half the files are then mutated by deleting, duplicating, moving or
truncating tags, or inserting tokens that switch the tree builder's insertion
mode, like `</table>` or `<svg>`. The output is deterministic for a given
`--seed`.

Coverage minimisation needs a parser, so it belongs in the consuming project,
e.g. `cargo fuzz cmin`.

## Packing

`npm run pack`/`mise run pack` packs a tier into a single `.tar.gz`, if e.g.
`mise run fetch -- bench` was run (writing `dist/html-corpus-bench`) then `pack`
would create `dist/html-corpus-bench.tar.gz`. It writes a tier's pages and a
`pages.json` manifest to `dist/html-corpus-<tier>.tar.gz`.

## Sample

From `CC-MAIN-2026-43`, a 1 MiB window at a random position in each of 1,000
random WARC files. This results in 23,843 HTML responses with status 200.
Filtering so the corpus contains 1 page per host leaves us with 21,667 pages. A
record counts when it starts inside the 1 MiB window, even if it ends past it,
this means large pages are as likely to be picked as small ones. Some pages may
be XHTML, as filtering is done by checking Common Crawl's detected payload type
contains `html`, but this is fine as these pages should be valid HTML.

`validate` picks a random 20,000 sample of the 21,667 pages. `web` and `bench`
are proportional stratified samples over size, valid UTF-8, doctype, and
WordPress. Some stats:

| Set        |  Files | p10 KiB | p50 KiB | p90 KiB | Not UTF-8 | No doctype | WordPress | `<svg>` | `<table>` |
| ---------- | -----: | ------: | ------: | ------: | --------: | ---------: | --------: | ------: | --------: |
| candidates | 21,667 |      20 |      99 |     395 |        2% |         3% |       40% |     51% |       21% |
| `web`      |  2,000 |      20 |      98 |     388 |        2% |         3% |       40% |     49% |       21% |
| `bench`    |    100 |      19 |      97 |     339 |        2% |         3% |       40% |     53% |       17% |

Common Crawl samples URLs rather than page views, which means the corpus isn't
over-indexed by large websites.

## Manifest fields

| Field       | Meaning                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`      | file name in `corpus/`: the host for sampled pages                                                                                         |
| `url`       | fetched URL                                                                                                                                |
| `source`    | `warc`, `offset` and `length` of the record's gzip member                                                                                  |
| `sha256`    | hash of the response body                                                                                                                  |
| `bytes`     | body length                                                                                                                                |
| `charset`   | WHATWG encoding name from the BOM, then `Content-Type`, then a `<meta>` in the first 1024 bytes, skipping unknown labels; `null` when none |
| `utf8`      | the body decodes as UTF-8                                                                                                                  |
| `doctype`   | a doctype comes first, after any BOM, whitespace and comments                                                                              |
| `generator` | `wordpress`, `nextjs`, `nuxt`, `shopify`, `wix`, `squarespace`, `drupal`, `joomla` or `other`                                              |
| `script`    | share of bytes inside `<script>`                                                                                                           |
| `tags`      | which of `svg`, `math`, `table`, `template`, `iframe` and `frameset` appear                                                                |

Vendored entries have `name`, `url`, `sha256` and `license`.

## Rebuilding the sample

```sh
mise run sample -- --crawl CC-MAIN-2026-43 --files 1000 --seed 1
mise run select -- --seed 1
```

`sample` writes `work/candidates.jsonl` and caches each body in `--cache` when
its window is fetched. Each window's result is kept in `work/windows/`, keyed by
the window and the source of `sample.mjs` and `warc.mjs`, so a rerun only
downloads windows it doesn't have.

## Licence

Pages remain their authors' work, under the [Common Crawl terms of use].
Vendored entries list their licence. Scripts in this repo are licensed under
MIT.

[Common Crawl]: https://commoncrawl.org/
[Common Crawl terms of use]: https://commoncrawl.org/terms-of-use
