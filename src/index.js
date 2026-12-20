// freeRAG as a library: add the chat widget to an app you already run.
//
//   import express from "express";
//   import freerag from "freerag";
//
//   const app = express();
//   app.use(await freerag());            // docs in ./chatbot
//   app.listen(3000);                    // your normal npm start
//
// The index is built automatically on first run and rebuilt whenever a
// document in the folder changes. No separate commands, no second server.

import path from "node:path";
import { ensureIndex } from "./ingest.js";
import { createApp } from "./server.js";

export default async function freerag(options = {}) {
  const dir = options.dir ? path.resolve(options.dir) : path.resolve(process.cwd(), "chatbot");
  await ensureIndex(dir);
  return createApp(dir);
}

export { createApp, serve } from "./server.js";
export { ingest, ensureIndex } from "./ingest.js";
export { crawlSite, readUrlsFile } from "./crawl.js";
export { doctor, runDoctor } from "./doctor.js";
export { rerankAvailable } from "./rerank.js";
