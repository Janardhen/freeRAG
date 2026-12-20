// Doctor: a self-test for a built index. Before real visitors trust
// the chatbot, doctor checks whether the search can actually find its
// own content again.
//
// How it works (no language model needed, fully offline):
//   1. Probe generation — from every source, doctor takes a spread of
//      its chunks and turns one distinctive sentence from each chunk
//      into a probe question ("tell me about: <sentence>"). A healthy
//      index must retrieve the chunk that sentence came from.
//   2. Retrieval test — each probe runs through the SAME retrieve()
//      the live server uses. Doctor records where the source chunk
//      ranked: rank 1, in the top 4 (what a visitor's answer is built
//      from), or missing entirely.
//   3. Report — hit rates, a 0-100 health score, the weakest sources,
//      chunks no probe could find ("dead chunks"), and, when a
//      feedback.jsonl exists, the questions visitors rated down —
//      the document gaps worth fixing first.
//
// Score meaning: 90+ healthy, 70-89 usable with weak spots, below 70
// the index needs work (usually: documents chunked badly, or the
// embedding provider is the keyword fallback — say so in the report).
//
// The report prints to the terminal and is written as
// doctor-report.md inside the chatbot folder.

import fs from "node:fs";
import path from "node:path";
import { loadIndex, retrieve } from "./server.js";
import { provider } from "./embed.js";
import { DOCTOR_REPORT_FILE } from "./ingest.js";

const PROBES_PER_SOURCE = 5;
const TOP_K = 4;

// Pick the most "distinctive" sentence of a chunk: the longest
// sentence with at least a few uncommon (long) words — distinctive
// enough that a healthy search should find this exact chunk.
export function probeSentence(text) {
  const sentences = String(text)
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 50 && s.length <= 240);
  if (!sentences.length) return null;
  const score = (s) =>
    s.length + 8 * (s.toLowerCase().match(/[a-z]{7,}/g) || []).length;
  return sentences.sort((a, b) => score(b) - score(a))[0];
}

// Build the probe set: [{ source, chunkIndex, question }].
export function buildProbes(index, perSource = PROBES_PER_SOURCE) {
  const bySource = new Map();
  index.records.forEach((r, i) => {
    if (!bySource.has(r.source)) bySource.set(r.source, []);
    bySource.get(r.source).push(i);
  });
  const probes = [];
  for (const [source, idxs] of bySource) {
    // Spread picks across the document instead of clustering at the
    // start: first, last, and evenly spaced in between.
    const picks = new Set();
    for (let j = 0; j < Math.min(perSource, idxs.length); j++) {
      picks.add(idxs[Math.floor((j * idxs.length) / Math.min(perSource, idxs.length))]);
    }
    for (const i of [...picks].sort((a, b) => a - b)) {
      const sentence = probeSentence(index.records[i].text);
      if (!sentence) continue;
      probes.push({
        source,
        recordIndex: i,
        chunkIndex: index.records[i].chunkIndex,
        question: sentence.replace(/[.!?]+$/, ""),
      });
    }
  }
  return probes;
}

export async function runDoctor(chatbotDir) {
  const index = loadIndex(chatbotDir);
  const probes = buildProbes(index);
  if (!probes.length) {
    throw new Error("Doctor found no chunk it could build a probe from — the index may be empty or the texts too short.");
  }

  const results = [];
  const foundAt = new Map(); // recordIndex -> best rank across probes
  for (const probe of probes) {
    const hits = await retrieve(index, probe.question, TOP_K);
    const pos = hits.findIndex(
      (h) => h.source === probe.source && h.chunkIndex === probe.chunkIndex,
    );
    const rank = pos === -1 ? null : pos + 1;
    if (rank) {
      const prev = foundAt.get(probe.recordIndex);
      if (!prev || rank < prev) foundAt.set(probe.recordIndex, rank);
    }
    results.push({ ...probe, rank });
  }

  const total = results.length;
  const at1 = results.filter((r) => r.rank === 1).length;
  const atK = results.filter((r) => r.rank !== null).length;
  const missed = results.filter((r) => r.rank === null);
  const mrr =
    results.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / total;
  // Health: mostly "did the answer set include the right chunk at
  // all" (hit@K), partly "was it first" (hit@1), partly MRR.
  const score = Math.round(100 * (0.6 * (atK / total) + 0.25 * (at1 / total) + 0.15 * mrr));

  const bySource = new Map();
  for (const r of results) {
    if (!bySource.has(r.source)) bySource.set(r.source, { total: 0, found: 0 });
    const s = bySource.get(r.source);
    s.total++;
    if (r.rank) s.found++;
  }
  const weakSources = [...bySource.entries()]
    .map(([source, s]) => ({ source, ...s, rate: s.found / s.total }))
    .filter((s) => s.rate < 1)
    .sort((a, b) => a.rate - b.rate);

  // Down-rated visitor questions, if the server has collected any.
  let downRated = [];
  const feedbackFile = path.join(chatbotDir, "feedback.jsonl");
  if (fs.existsSync(feedbackFile)) {
    downRated = fs
      .readFileSync(feedbackFile, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try { return JSON.parse(line); } catch { return null; }
      })
      .filter((e) => e && e.rating === "down" && e.question)
      .map((e) => e.question);
  }

  const verdict =
    score >= 90 ? "Healthy" : score >= 70 ? "Usable, with weak spots" : "Needs work";

  return {
    score, verdict,
    provider: index.provider || provider(),
    sources: bySource.size,
    chunks: index.count,
    probes: total,
    hitAt1: at1 / total,
    hitAtK: atK / total,
    mrr,
    weakSources,
    missed: missed.slice(0, 10).map((r) => ({
      source: r.source, chunkIndex: r.chunkIndex, probe: r.question.slice(0, 120),
    })),
    downRated: downRated.slice(0, 10),
    generatedAt: new Date().toISOString(),
  };
}

export function formatReport(report) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const lines = [
    `# freeRAG Doctor report`,
    ``,
    `Generated: ${report.generatedAt}`,
    ``,
    `**Health score: ${report.score}/100 — ${report.verdict}**`,
    ``,
    `- Embeddings provider: ${report.provider}`,
    `- Sources indexed: ${report.sources}`,
    `- Chunks indexed: ${report.chunks}`,
    `- Probe questions run: ${report.probes}`,
    `- Right chunk ranked #1: ${pct(report.hitAt1)} of probes`,
    `- Right chunk in the top ${TOP_K} (what answers are built from): ${pct(report.hitAtK)} of probes`,
    `- Mean reciprocal rank: ${report.mrr.toFixed(2)}`,
  ];
  if (report.provider === "local") {
    lines.push(
      ``,
      `Note: the "local" provider is the keyword-only fallback — no embedding model is active. ` +
        `Installing the bundled model (npm i freerag, without --no-optional) usually raises this score a lot.`,
    );
  }
  if (report.weakSources.length) {
    lines.push(``, `## Weakest sources`, ``);
    for (const s of report.weakSources) {
      lines.push(`- ${s.source} — found ${s.found}/${s.total} probes (${pct(s.rate)})`);
    }
  }
  if (report.missed.length) {
    lines.push(``, `## Probes that found nothing (fix these documents first)`, ``);
    for (const m of report.missed) {
      lines.push(`- [${m.source} #${m.chunkIndex}] "${m.probe}..."`);
    }
  }
  if (report.downRated.length) {
    lines.push(``, `## Questions visitors rated down`, ``);
    for (const q of report.downRated) lines.push(`- ${q}`);
  }
  if (!report.weakSources.length && !report.missed.length) {
    lines.push(``, `Every probe found its chunk. This index is in good shape.`);
  }
  return lines.join("\n") + "\n";
}

export async function doctor(chatbotDir) {
  const report = await runDoctor(chatbotDir);
  const text = formatReport(report);
  console.log(text);
  const out = path.join(chatbotDir, DOCTOR_REPORT_FILE);
  fs.writeFileSync(out, text);
  console.log(`Report written to ${out}`);
  return report;
}
