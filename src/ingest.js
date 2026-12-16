// Ingest: read every PDF / TXT / MD file in the chatbot/ folder, split it
// into chunks (heading-aware for text/markdown, fixed-size for PDFs),
// embed each chunk, and write a single JSON index (chatbot/.index.json)
// that the server loads at startup.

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

// --- Heading-aware chunking for .md / .txt -----------------------------------
//
// Documents with headings chunk far better along their own structure
// than at fixed character offsets: a chunk that is exactly the
// "Refunds" section answers refund questions; a fixed window that
// straddles two sections answers neither well. Sections are split on
// markdown headings (ATX and setext) and on clear standalone heading
// lines in plain text. Each chunk records its heading path
// ("Returns > Refunds"); the path is prepended to the text that gets
// embedded and keyword-indexed, so the chunk matches its topic words
// even when the body never repeats them. PDFs and heading-less text
// keep the fixed-size splitter above.

const estTokens = (s) => Math.ceil(s.length / 4); // ~4 chars per token
const CHUNK_TARGET = 400; // tokens — pack paragraphs up to here
const CHUNK_MIN = 250; // below this, keep packing if the cap allows
const CHUNK_CAP = 512; // tokens — never ship a bigger chunk

function splitSections(text) {
  const lines = text.split(/\r?\n/);
  const sections = [];
  const stack = []; // [{ level, title }]
  let body = [];
  const flush = () => {
    sections.push({ path: stack.map((h) => h.title), body: body.join("\n") });
    body = [];
  };
  const setHeading = (level, title) => {
    flush();
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, title });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const atx = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (atx) {
      setHeading(atx[1].length, atx[2]);
      continue;
    }
    const next = (lines[i + 1] || "").trim();
    if (trimmed && (/^=+$/.test(next) || /^-+$/.test(next))) {
      setHeading(/^=+$/.test(next) ? 1 : 2, trimmed);
      i++; // consume the underline
      continue;
    }
    // Standalone heading line: short, no sentence punctuation, fenced
    // by blank lines (or the start of the document).
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const nextBlank = i === lines.length - 1 || !next;
    if (
      trimmed &&
      prevBlank &&
      nextBlank &&
      trimmed.length <= 80 &&
      !/[.,;:!?]$/.test(trimmed) &&
      !/^[-*>+•]/.test(trimmed) &&
      /[a-z]/i.test(trimmed)
    ) {
      setHeading(stack.length ? stack[stack.length - 1].level : 1, trimmed);
      continue;
    }
    body.push(line);
  }
  flush();
  return sections.filter((s) => s.body.trim().length > 0 || s.path.length > 0);
}

function splitOversized(text) {
  // One paragraph longer than the cap: pack its sentences, and hard-split
  // any single sentence that still overflows (~10% overlap).
  const pieces = [];
  let cur = "";
  const push = (t) => {
    if (t.trim().length > 40) pieces.push(t.trim());
  };
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (estTokens(sentence) > CHUNK_CAP) {
      push(cur);
      cur = "";
      const size = CHUNK_CAP * 4;
      const step = Math.floor(size * 0.9);
      for (let i = 0; i < sentence.length; i += step) push(sentence.slice(i, i + size));
      continue;
    }
    if (cur && estTokens(`${cur} ${sentence}`) > CHUNK_CAP) {
      push(cur);
      cur = sentence;
    } else {
      cur = cur ? `${cur} ${sentence}` : sentence;
    }
  }
  push(cur);
  return pieces;
}

function packSection(body) {
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const chunks = [];
  let cur = "";
  const flush = () => {
    if (cur.trim().length > 40) chunks.push(cur.trim());
    cur = "";
  };
  for (const para of paragraphs) {
    if (estTokens(para) > CHUNK_CAP) {
      flush();
      chunks.push(...splitOversized(para));
      continue;
    }
    const joined = cur ? `${cur}\n\n${para}` : para;
    if (!cur || estTokens(joined) <= CHUNK_TARGET || (estTokens(joined) <= CHUNK_CAP && estTokens(cur) < CHUNK_MIN)) {
      cur = joined;
    } else {
      flush();
      cur = para;
    }
  }
  flush();
  return chunks;
}

// Returns [{ heading, text }] — heading is the " > "-joined path or null.
export function chunkDocument(text, ext) {
  if (ext === ".pdf") return chunkText(text).map((t) => ({ heading: null, text: t }));
  const sections = splitSections(text);
  if (!sections.some((s) => s.path.length > 0)) {
    return chunkText(text).map((t) => ({ heading: null, text: t }));
  }
  const out = [];
  for (const s of sections) {
    const heading = s.path.length ? s.path.join(" > ") : null;
    for (const t of packSection(s.body)) out.push({ heading, text: t });
  }
  return out.length ? out : chunkText(text).map((t) => ({ heading: null, text: t }));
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
    const chunks = chunkDocument(text, path.extname(file).toLowerCase());
    console.log(`  ${file}: ${chunks.length} chunks`);
    // The heading path is part of the indexed text: it is embedded (and
    // later keyword-indexed) together with the chunk body.
    const vectors = await embedBatch(
      chunks.map((c) => (c.heading ? `${c.heading}\n${c.text}` : c.text)),
    );
    chunks.forEach((chunk, idx) => {
      const record = { source: file, chunkIndex: idx, text: chunk.text, vector: vectors[idx] };
      if (chunk.heading) record.heading = chunk.heading;
      records.push(record);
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
