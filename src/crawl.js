// Website crawl: turn a website into documents the ingest pipeline
// can chunk, embed and index exactly like PDFs.
//
// How a site owner uses it (no code):
//   1. Put web addresses in chatbot/urls.txt — one per line. A line
//      can be a single page, or a whole site: when the address is (or
//      has) a sitemap, every page listed in the sitemap is fetched.
//   2. Run ingest (or just start the server — the index builds
//      itself, and editing urls.txt triggers a rebuild like any
//      document change).
// Or from the command line:  freerag crawl <url> [folder]
// which appends the address to that folder's urls.txt and re-indexes.
//
// A sitemap is a file most websites already publish (usually at
// /sitemap.xml) listing every page on the site, so the crawler does
// not have to guess addresses or follow links blindly.
//
// Safety limits, on purpose:
//   - Same site only: pages on a different host are never fetched,
//     so a sitemap cannot send the crawler across the internet.
//   - Page cap: at most MAX_PAGES pages per starting address
//     (CRAWL_MAX_PAGES env, default 50).
//   - Each page fetch times out after 15 seconds; a failed page is
//     reported and skipped, never fatal to the whole ingest.
//   - The crawler identifies itself with a freerag User-Agent.

import fs from "node:fs";
import path from "node:path";

export const URLS_FILE = "urls.txt";
const MAX_PAGES = () => Math.max(1, Number(process.env.CRAWL_MAX_PAGES) || 50);
const FETCH_TIMEOUT_MS = 15000;
const USER_AGENT = "freerag-crawler/0.4 (+https://github.com/Janardhen/freeRAG)";

const ENTITIES = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"',
  "&#39;": "'", "&apos;": "'", "&nbsp;": " ",
};

export function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&[a-z#0-9]+;/gi, (m) => ENTITIES[m] ?? m);
}

// Extract the <title> of a page, or "" when it has none.
export function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1].replace(/\s+/g, " ").trim()) : "";
}

// Convert a page's HTML into markdown-ish plain text that the
// existing heading-aware chunker (ingest.js) understands: headings
// become markdown headings, list items become lines, and navigation,
// scripts, styles and other non-content blocks are dropped.
export function htmlToText(html) {
  let s = String(html);
  // Drop blocks that are never page content.
  s = s.replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<(nav|footer|header|aside|form)\b[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  // Headings -> markdown headings (the chunker splits on these).
  s = s.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n\n# $1\n\n");
  s = s.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n\n## $1\n\n");
  s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n\n### $1\n\n");
  s = s.replace(/<h[4-6][^>]*>([\s\S]*?)<\/h[4-6]>/gi, "\n\n#### $1\n\n");
  // Structure -> line breaks before tags disappear.
  s = s.replace(/<li[^>]*>/gi, "\n- ");
  s = s.replace(/<\/(p|div|section|article|tr|li|blockquote)>/gi, "\n\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  // Every remaining tag goes; link text stays, link targets go.
  s = s.replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  return s
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Pull every <loc> address out of sitemap XML.
export function parseSitemap(xml) {
  const urls = [];
  for (const m of String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    urls.push(decodeEntities(m[1].trim()));
  }
  return urls;
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html, application/xml, text/xml, */*" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text: await res.text(), contentType: res.headers.get("content-type") || "" };
}

const looksLikeSitemapUrl = (u) => /\.xml($|\?)/i.test(u) || /sitemap/i.test(u);

const sameHost = (u, host) => {
  try {
    return new URL(u).host === host;
  } catch {
    return false; // a malformed <loc> entry is skipped, never fatal
  }
};

// Expand sitemap XML into page addresses. A sitemap index points at
// other sitemaps instead of pages: follow one level of those.
async function expandSitemap(xml, log) {
  const urls = parseSitemap(xml);
  const nested = urls.filter((u) => {
    try {
      return looksLikeSitemapUrl(new URL(u).pathname);
    } catch {
      return false;
    }
  });
  if (nested.length && nested.length === urls.length) {
    const all = [];
    for (const sub of nested.slice(0, 10)) {
      try {
        const subXml = await fetchText(sub);
        all.push(...parseSitemap(subXml.text));
      } catch (err) {
        log(`  sitemap ${sub}: skipped (${err.message})`);
      }
    }
    return all;
  }
  return urls;
}

// Resolve one starting address to the list of page addresses to
// fetch: the address itself when it is a page; its sitemap's pages
// when it is a sitemap; and when it is a page on a site that has a
// /sitemap.xml, that sitemap's pages (same host only).
async function resolvePageUrls(startUrl, log) {
  const start = new URL(startUrl);
  if (looksLikeSitemapUrl(start.pathname)) {
    const { text } = await fetchText(startUrl);
    const urls = await expandSitemap(text, log);
    return urls.filter((u) => sameHost(u, start.host));
  }
  // Plain page: try the site's sitemap first — if it exists, the
  // owner is asking us to index the site, not just one page.
  try {
    const sm = await fetchText(new URL("/sitemap.xml", start.origin).href);
    if (/<(urlset|sitemapindex)\b/i.test(sm.text)) {
      const urls = (await expandSitemap(sm.text, log)).filter((u) =>
        sameHost(u, start.host),
      );
      if (urls.length) return urls;
    }
  } catch {
    /* no sitemap — fall through to the single page */
  }
  return [startUrl];
}

// Crawl one starting address. Returns [{ url, title, text }] — one
// entry per successfully fetched page with real content on it.
export async function crawlSite(startUrl, log = console.log) {
  const pageUrls = (await resolvePageUrls(startUrl, log)).slice(0, MAX_PAGES());
  const pages = [];
  for (const url of pageUrls) {
    try {
      const { text, contentType } = await fetchText(url);
      let isSitemap = /xml/i.test(contentType);
      try {
        if (looksLikeSitemapUrl(new URL(url).pathname)) isSitemap = true;
      } catch {
        /* malformed address — the fetch below already failed or the
           text conversion will decide; never crash the crawl */
      }
      if (isSitemap) continue;
      const title = extractTitle(text);
      const body = htmlToText(text);
      if (body.length < 40) {
        log(`  ${url}: skipped (almost no text content)`);
        continue;
      }
      pages.push({ url, title, text: title ? `# ${title}\n\n${body}` : body });
    } catch (err) {
      log(`  ${url}: skipped (${err.message})`);
    }
  }
  return pages;
}

// Read chatbot/urls.txt: one address per line, blank lines and
// #-comments ignored. Returns [] when the file does not exist.
export function readUrlsFile(chatbotDir) {
  const file = path.join(chatbotDir, URLS_FILE);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}
