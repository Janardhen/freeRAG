// Server: serves the overlay widget and answers questions with RAG.
//
//   GET  /widget.js        -> the drop-in chat widget (embed this on any site)
//   POST /api/chat         -> { question } => { answer, sources }
//   POST /api/chat/stream  -> same, streamed as Server-Sent Events
//   POST /api/feedback     -> { question, answer, rating } logged for review
//
// Answers are generated from the retrieved chunks only. Retrieval is
// hybrid: a vector (cosine) ranking and a BM25 keyword ranking are
// fused with Reciprocal Rank Fusion, so semantic matches and exact
// terms (model numbers, names) both surface. Providers:
//   openai  — OPENAI_API_KEY set (or EMBED_PROVIDER=openai)
//   ollama  — EMBED_PROVIDER=ollama, fully local / offline
//   local   — no key at all: hashing embeddings + extractive answers

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { embed, cosine, provider, usingLLM } from "./embed.js";
import { buildBM25, bm25Scores, extractIdentifiers } from "./bm25.js";
import { rerankScores } from "./rerank.js";
import { INDEX_FILE } from "./ingest.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SYSTEM_PROMPT =
  "You are a helpful assistant embedded on a website. Answer ONLY from the provided context. " +
  "If the context does not contain the answer, say you don't know and suggest contacting support. " +
  "Cite sources inline like [1], [2]. Keep answers short and plain.";

// BM25 stats are computed from the stored chunk texts and cached per
// index object — nothing is added to the on-disk index format, so
// indexes built by older versions work as-is.
const bm25Cache = new WeakMap();

function bm25Stats(index) {
  let stats = bm25Cache.get(index);
  if (!stats) {
    stats = buildBM25(index.records);
    bm25Cache.set(index, stats);
  }
  return stats;
}

export function loadIndex(chatbotDir) {
  const file = path.join(chatbotDir, INDEX_FILE);
  if (!fs.existsSync(file)) {
    throw new Error(`No index found at ${file}. Run: npx freerag ingest`);
  }
  const index = JSON.parse(fs.readFileSync(file, "utf8"));
  bm25Stats(index); // build keyword stats now, not on the first question
  return index;
}

const RRF_K = 60;

// Hybrid retrieval: rank the chunks by vector cosine similarity AND by
// BM25 keyword score, then fuse the two rankings with Reciprocal Rank
// Fusion. On top of the fusion, a chunk containing an exact identifier
// from the question (a SKU / model number, matched as a whole token) is
// pinned above the fused results — when a visitor types "X200", the
// X200 chunk is the answer, whatever the embeddings prefer. Each result
// carries the fused score as `score`, plus `vscore` / `bscore` /
// `exact` for debugging.
export async function retrieve(index, question, k = 4) {
  const records = index.records;
  if (!records.length) return [];
  const stats = bm25Stats(index);
  const qv = await embed(question);
  const vScores = records.map((r) => cosine(qv, r.vector));
  const bScores = bm25Scores(stats, question);

  const qIds = extractIdentifiers(question);
  const exact = records.map((_, i) =>
    qIds.size ? [...qIds].some((id) => stats.docs[i].ids.has(id)) : false,
  );

  const rankOf = (scores, onlyPositive) => {
    const ranks = new Array(records.length).fill(0);
    records
      .map((_, i) => i)
      .filter((i) => !onlyPositive || scores[i] > 0)
      .sort((a, b) => scores[b] - scores[a] || a - b)
      .forEach((idx, pos) => (ranks[idx] = pos + 1));
    return ranks;
  };
  const vRank = rankOf(vScores, false);
  // Chunks with no keyword overlap stay out of the BM25 list entirely,
  // so a query with zero overlap degrades to the pure vector ranking.
  const bRank = rankOf(bScores, true);

  const fused = records.map((_, i) => {
    let s = 1 / (RRF_K + vRank[i]);
    if (bRank[i]) s += 1 / (RRF_K + bRank[i]);
    return s;
  });
  const ordered = records
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(exact[b]) - Number(exact[a]) ||
        fused[b] - fused[a] ||
        vScores[b] - vScores[a] ||
        a - b,
    )
    .map((i) => ({
      ...records[i],
      score: fused[i],
      vscore: vScores[i],
      bscore: bScores[i],
      exact: exact[i],
    }));

  // Rerank pass: a cross-encoder re-reads the question together with
  // each of the top candidates and re-orders them by true relevance
  // (see rerank.js). Exact-identifier pins stay on top — a typed model
  // number outranks any model's opinion. When the reranker is off or
  // unavailable, rerankScores returns null and the fused order stands.
  const poolSize = Math.max(k, Number(process.env.RERANK_POOL) || 20);
  const pool = ordered.slice(0, Math.min(poolSize, ordered.length));
  const rScores = await rerankScores(
    question,
    pool.map((h) => (h.heading ? `${h.heading}\n${h.text}` : h.text)),
  );
  if (rScores) {
    pool.forEach((h, i) => (h.rscore = rScores[i]));
    pool.sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) || b.rscore - a.rscore || b.score - a.score,
    );
  }
  return pool.slice(0, k);
}

function buildMessages(question, hits) {
  const context = hits.map((h, i) => `[${i + 1}] (${h.source}) ${h.text}`).join("\n\n");
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `Context:\n${context}\n\nQuestion: ${question}` },
  ];
}

export async function answerOnce(question, hits) {
  const messages = buildMessages(question, hits);
  if (provider() === "ollama") {
    const host = process.env.OLLAMA_HOST || "http://localhost:11434";
    const model = process.env.CHAT_MODEL || "llama3.1";
    const res = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, stream: false }),
    });
    if (!res.ok) throw new Error(`Ollama chat failed: ${res.status} ${await res.text()}`);
    const data = await res.json();
    return data.message.content;
  }
  const model = process.env.CHAT_MODEL || "gpt-4o-mini";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({ model, messages }),
  });
  if (!res.ok) throw new Error(`OpenAI chat failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.choices[0].message.content;
}

// Async generator of answer text pieces, for the streaming endpoint.
export async function* answerStream(question, hits) {
  const messages = buildMessages(question, hits);
  if (provider() === "ollama") {
    const host = process.env.OLLAMA_HOST || "http://localhost:11434";
    const model = process.env.CHAT_MODEL || "llama3.1";
    const res = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, stream: true }),
    });
    if (!res.ok) throw new Error(`Ollama chat failed: ${res.status}`);
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const piece = JSON.parse(line)?.message?.content;
        if (piece) yield piece;
      }
    }
    return;
  }
  const model = process.env.CHAT_MODEL || "gpt-4o-mini";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({ model, messages, stream: true }),
  });
  if (!res.ok) throw new Error(`OpenAI chat failed: ${res.status}`);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        const piece = JSON.parse(payload)?.choices?.[0]?.delta?.content;
        if (piece) yield piece;
      } catch {
        /* partial JSON across chunks — wait for more */
      }
    }
  }
}

function extractiveAnswer(hits) {
  return (
    "Based on the documents:\n\n" +
    hits.map((h) => `• ${h.text}`).join("\n\n") +
    "\n\n(Set OPENAI_API_KEY or EMBED_PROVIDER=ollama for fully written answers.)"
  );
}

export function createApp(chatbotDir) {
  const index = loadIndex(chatbotDir);
  const app = express();
  app.use(express.json());
  app.use("/widget.js", express.static(path.join(__dirname, "..", "public", "widget.js")));
  app.get("/", (_req, res) => {
    res.sendFile(path.join(__dirname, "..", "public", "demo.html"));
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, chunks: index.count, provider: index.provider });
  });

  app.post("/api/chat", async (req, res) => {
    const question = (req.body?.question || "").toString().trim();
    if (!question) return res.status(400).json({ error: "question is required" });
    try {
      const hits = await retrieve(index, question);
      const sources = hits.map((h) => ({ source: h.source, text: h.text, score: +h.score.toFixed(3) }));
      const answer = usingLLM() ? await answerOnce(question, hits) : extractiveAnswer(hits);
      res.json({ answer, sources });
    } catch (err) {
      res.status(500).json({ error: String(err.message || err) });
    }
  });

  app.post("/api/chat/stream", async (req, res) => {
    const question = (req.body?.question || "").toString().trim();
    if (!question) return res.status(400).json({ error: "question is required" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const hits = await retrieve(index, question);
      send("sources", hits.map((h) => ({ source: h.source, score: +h.score.toFixed(3) })));
      if (usingLLM()) {
        for await (const piece of answerStream(question, hits)) send("token", { text: piece });
      } else {
        const text = extractiveAnswer(hits);
        for (const word of text.split(/(?<=\s)/)) send("token", { text: word });
      }
      send("done", {});
    } catch (err) {
      send("error", { error: String(err.message || err) });
    }
    res.end();
  });

  app.post("/api/feedback", (req, res) => {
    const { question, answer, rating } = req.body || {};
    if (!["up", "down"].includes(rating)) {
      return res.status(400).json({ error: "rating must be 'up' or 'down'" });
    }
    const line = JSON.stringify({ at: new Date().toISOString(), question, answer, rating });
    fs.appendFileSync(path.join(chatbotDir, "feedback.jsonl"), line + "\n");
    res.json({ ok: true });
  });

  return app;
}

export async function serve(chatbotDir, port = process.env.PORT || 4173) {
  const { ensureIndex } = await import("./ingest.js");
  await ensureIndex(chatbotDir);
  const app = createApp(chatbotDir);
  return app.listen(port, () => {
    console.log(`freerag serving on http://localhost:${port}`);
    console.log(`Embed this on any page: <script src="http://localhost:${port}/widget.js" data-api="http://localhost:${port}" async></script>`);
  });
}
