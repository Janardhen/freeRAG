// Ingest: read every PDF / TXT / MD file in the chatbot/ folder, split it
// into overlapping chunks, embed each chunk, and write a single JSON index
// (chatbot/.index.json) that the server loads at startup.

import fs from "node:fs";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { embedBatch, provider } from "./embed.js";

export const INDEX_FILE = ".index.json";

export function chunkText(text, size = 900, overlap = 150) {
  const clean = text.replace(/\s+/g, " ").trim();
  const chunks = [];
  let i = 0;
  while (i < clean.length) {
    chunks.push(clean.slice(i, i + size));
    if (i + size >= clean.length) break;
    i += size - overlap;
  }
  return chunks.filter((c) => c.trim().length > 40);
}

export async function readDocument(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") {
    const buf = new Uint8Array(fs.readFileSync(filePath));
    const pdf = await getDocumentProxy(buf);
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  }
  if (ext === ".txt" || ext === ".md") {
    return fs.readFileSync(filePath, "utf8");
  }
  return null;
}

export async function ingest(chatbotDir) {
  if (!fs.existsSync(chatbotDir)) {
    throw new Error(`Folder not found: ${chatbotDir} — create it and drop your PDFs in.`);
  }
  const files = fs
    .readdirSync(chatbotDir)
    .filter((f) => [".pdf", ".txt", ".md"].includes(path.extname(f).toLowerCase()));

  if (files.length === 0) {
    throw new Error(`No .pdf, .txt or .md files in ${chatbotDir}. Add your documents first.`);
  }

  const { initProvider } = await import("./embed.js");
  await initProvider();

  const records = [];
  for (const file of files) {
    const text = await readDocument(path.join(chatbotDir, file));
    if (!text) continue;
    const chunks = chunkText(text);
    console.log(`  ${file}: ${chunks.length} chunks`);
    const vectors = await embedBatch(chunks);
    chunks.forEach((chunk, idx) => {
      records.push({ source: file, chunkIndex: idx, text: chunk, vector: vectors[idx] });
    });
  }

  const index = {
    createdAt: new Date().toISOString(),
    provider: provider(),
    count: records.length,
    records,
  };
  const out = path.join(chatbotDir, INDEX_FILE);
  fs.writeFileSync(out, JSON.stringify(index));
  console.log(`Indexed ${records.length} chunks from ${files.length} file(s) -> ${out}`);
  console.log(`Embeddings: ${index.provider}`);
  return index;
}

// Build the index if it is missing or older than any document in the
// folder. This is what lets users skip the ingest step entirely — the
// server just does it on startup.
export async function ensureIndex(chatbotDir) {
  const indexPath = path.join(chatbotDir, INDEX_FILE);
  if (fs.existsSync(indexPath)) {
    const indexMtime = fs.statSync(indexPath).mtimeMs;
    const stale = fs
      .readdirSync(chatbotDir)
      .filter((f) => [".pdf", ".txt", ".md"].includes(path.extname(f).toLowerCase()))
      .some((f) => fs.statSync(path.join(chatbotDir, f)).mtimeMs > indexMtime);
    if (!stale) return JSON.parse(fs.readFileSync(indexPath, "utf8"));
    console.log("Documents changed — rebuilding the search index…");
  }
  return ingest(chatbotDir);
}
