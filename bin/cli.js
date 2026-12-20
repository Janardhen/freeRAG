#!/usr/bin/env node
// freerag — CLI for freerag.
//
//   freerag                  Serve the widget + /api/chat (index builds itself)
//   freerag ingest [folder]  Build the search index from ./chatbot (or [folder])
//   freerag crawl <url> [folder]
//                            Add a web address (page or whole site via its
//                            sitemap) to the folder's urls.txt and re-index
//   freerag doctor [folder]  Self-test a built index and write a health report
//   freerag serve  [folder]  Same as bare `freerag` (PORT env, default 4173)

import fs from "node:fs";
import path from "node:path";
import { ingest } from "../src/ingest.js";
import { serve } from "../src/server.js";
import { doctor } from "../src/doctor.js";
import { URLS_FILE } from "../src/crawl.js";

const [cmd, arg1, arg2] = process.argv.slice(2);
const folderFor = (arg) =>
  arg ? path.resolve(arg) : path.resolve(process.cwd(), "chatbot");
const chatbotDir = folderFor(cmd === "crawl" ? arg2 : arg1);

if (cmd === "ingest") {
  console.log(`Reading documents from ${chatbotDir}`);
  await ingest(chatbotDir);
} else if (cmd === "crawl") {
  const url = arg1;
  if (!url || !/^https?:\/\//i.test(url)) {
    console.error("Usage: freerag crawl <url> [folder]  — url must start with http:// or https://");
    process.exit(1);
  }
  fs.mkdirSync(chatbotDir, { recursive: true });
  const urlsPath = path.join(chatbotDir, URLS_FILE);
  const existing = fs.existsSync(urlsPath)
    ? fs.readFileSync(urlsPath, "utf8").split(/\r?\n/).map((l) => l.trim())
    : [];
  if (existing.includes(url)) {
    console.log(`${url} is already in ${urlsPath}`);
  } else {
    fs.appendFileSync(urlsPath, (existing.length && existing[existing.length - 1] ? "\n" : "") + url + "\n");
    console.log(`Added ${url} to ${urlsPath}`);
  }
  console.log(`Reading documents from ${chatbotDir}`);
  await ingest(chatbotDir);
} else if (cmd === "doctor") {
  await doctor(chatbotDir);
} else if (cmd === "serve" || cmd === undefined) {
  // Default: one command does everything — the index builds itself on
  // startup and rebuilds whenever the documents change.
  await serve(chatbotDir);
} else {
  console.log(`freerag

Usage:
  freerag [folder]              Start the chat server (index builds itself)
  freerag ingest [folder]       Rebuild the search index manually
  freerag crawl <url> [folder]  Index a web page or whole site (via sitemap)
  freerag doctor [folder]       Self-test the index, write doctor-report.md

Quick start:
  1. Drop your PDFs into a chatbot/ folder — or list web addresses in
     chatbot/urls.txt, one per line
  2. freerag
  3. Add to any web page:
     <script src="http://localhost:4173/widget.js" data-api="http://localhost:4173" async></script>

Already have an Express app? Skip the CLI entirely:
  import freerag from "freerag";
  app.use(await freerag());
`);
}
