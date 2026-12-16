#!/usr/bin/env node
// freerag — CLI for freerag.
//
//   freerag ingest [folder]   Build the search index from ./chatbot (or [folder])
//   freerag serve  [folder]   Serve the widget + /api/chat  (PORT env, default 4173)

import path from "node:path";
import { ingest } from "../src/ingest.js";
import { serve } from "../src/server.js";

const [cmd, folderArg] = process.argv.slice(2);
const chatbotDir = folderArg ? path.resolve(folderArg) : path.resolve(process.cwd(), "chatbot");

if (cmd === "ingest") {
  console.log(`Reading documents from ${chatbotDir}`);
  await ingest(chatbotDir);
} else if (cmd === "serve" || cmd === undefined) {
  // Default: one command does everything — the index builds itself on
  // startup and rebuilds whenever the documents change.
  await serve(chatbotDir);
} else {
  console.log(`freerag

Usage:
  freerag [folder]          Start the chat server (index builds itself)
  freerag ingest [folder]   Rebuild the search index manually

Quick start:
  1. Drop your PDFs into a chatbot/ folder
  2. freerag
  3. Add to any web page:
     <script src="http://localhost:4173/widget.js" data-api="http://localhost:4173" async></script>

Already have an Express app? Skip the CLI entirely:
  import freerag from "freerag";
  app.use(await freerag());
`);
}
