// Website crawl tests: HTML-to-text conversion, sitemap parsing,
// urls.txt reading, a full crawl against a local test server (no
// external network), and ingest treating crawled pages as documents.

process.env.EMBED_PROVIDER = "local"; // deterministic, offline ingest

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  htmlToText, extractTitle, parseSitemap, crawlSite, readUrlsFile,
} from "../src/crawl.js";
import { ingest } from "../src/ingest.js";

const PAGE_A = `<!doctype html><html><head><title>Refund Policy</title>
<style>body{color:red}</style><script>track()</script></head><body>
<nav>Home Products Login</nav>
<h1>Refund Policy</h1>
<p>Customers can request a full refund within 30 days of delivery.</p>
<h2>How to start a refund</h2>
<p>Email support with your order number and the refund will be processed to the original payment method within five business days.</p>
<footer>Copyright Acme</footer></body></html>`;

const PAGE_B = `<!doctype html><html><head><title>Warranty</title></head><body>
<h1>Warranty</h1>
<p>Every Acme product carries a two year warranty covering manufacturing defects and premature component failure.</p>
</body></html>`;

let server;
let base;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/sitemap.xml") {
      res.setHeader("Content-Type", "application/xml");
      res.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>${base}/refund</loc></url>
        <url><loc>${base}/warranty</loc></url>
        <url><loc>https://example.invalid/other-host</loc></url>
      </urlset>`);
    } else if (req.url === "/refund") {
      res.setHeader("Content-Type", "text/html");
      res.end(PAGE_A);
    } else if (req.url === "/warranty") {
      res.setHeader("Content-Type", "text/html");
      res.end(PAGE_B);
    } else {
      res.statusCode = 404;
      res.end("not found");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test("htmlToText keeps content and headings, drops nav/scripts/styles", () => {
  const text = htmlToText(PAGE_A);
  assert.match(text, /# Refund Policy/);
  assert.match(text, /## How to start a refund/);
  assert.match(text, /full refund within 30 days/);
  assert.doesNotMatch(text, /track\(\)|color:red|Home Products Login|Copyright Acme/);
});

test("extractTitle and parseSitemap", () => {
  assert.equal(extractTitle(PAGE_A), "Refund Policy");
  assert.equal(extractTitle("<p>no title</p>"), "");
  const urls = parseSitemap(
    `<urlset><url><loc>https://x.test/a</loc></url><url><loc> https://x.test/b </loc></url></urlset>`,
  );
  assert.deepEqual(urls, ["https://x.test/a", "https://x.test/b"]);
});

test("readUrlsFile ignores blanks and comments, missing file is empty", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freerag-urls-"));
  assert.deepEqual(readUrlsFile(dir), []);
  fs.writeFileSync(
    path.join(dir, "urls.txt"),
    "# my sites\n\nhttps://a.test/\n  https://b.test/page  \n",
  );
  assert.deepEqual(readUrlsFile(dir), ["https://a.test/", "https://b.test/page"]);
});

test("crawlSite follows the sitemap, same host only, returns both pages", async () => {
  const pages = await crawlSite(`${base}/refund`, () => {});
  const urls = pages.map((p) => p.url).sort();
  assert.deepEqual(urls, [`${base}/refund`, `${base}/warranty`]);
  const refund = pages.find((p) => p.url.endsWith("/refund"));
  assert.equal(refund.title, "Refund Policy");
  assert.match(refund.text, /full refund within 30 days/);
});

test("ingest indexes crawled pages from urls.txt — and never indexes urls.txt itself", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freerag-crawl-ingest-"));
  fs.writeFileSync(path.join(dir, "urls.txt"), `${base}/refund\n`);
  const index = await ingest(dir);
  const sources = new Set(index.records.map((r) => r.source));
  assert.ok(sources.has(`${base}/refund`), "refund page indexed");
  assert.ok(sources.has(`${base}/warranty`), "warranty page indexed via sitemap");
  assert.ok(![...sources].some((s) => s.endsWith("urls.txt")), "urls.txt must not be a source");
  assert.ok(index.records.every((r) => !r.text.includes("/sitemap.xml")), "no sitemap text in chunks");
});
