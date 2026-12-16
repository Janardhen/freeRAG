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
} else if (cmd === "serve") {
  serve(chatbotDir);
} else {
  console.log(`freerag

Usage:
  freerag ingest [folder]   Index the PDFs in ./chatbot (or a folder you name)
  freerag serve  [folder]   Serve the chat widget and API

Quick start:
  1. Drop your PDFs into a chatbot/ folder
  2. freerag ingest
  3. freerag serve
  4. Add to any web page:
     <script src="http://localhost:4173/widget.js" data-api="http://localhost:4173" async></script>
`);
}
