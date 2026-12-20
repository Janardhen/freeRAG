// Reranker tests. The cross-encoder needs the optional
// @huggingface/transformers package and a one-time model download;
// when either is unavailable, rerankScores returns null and the
// model-dependent tests skip instead of failing — that fallback is
// itself part of the contract under test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rerankScores, rerankAvailable } from "../src/rerank.js";
import { embedBatch } from "../src/embed.js";
import { retrieve } from "../src/server.js";

const QUESTION = "What is the refund policy?";
const RELEVANT =
  "Our refund policy allows returns within 30 days of purchase with a receipt, and refunds go to the original payment method.";
const IRRELEVANT =
  "The X200 pump operates at 400 amps and must stay below 65 degrees during normal operation.";

test("RERANK=off disables the reranker completely", async () => {
  const prev = process.env.RERANK;
  process.env.RERANK = "off";
  try {
    assert.equal(await rerankScores(QUESTION, [RELEVANT]), null);
    assert.equal(await rerankAvailable(), false);
  } finally {
    if (prev === undefined) delete process.env.RERANK;
    else process.env.RERANK = prev;
  }
});

test("cross-encoder separates relevant from irrelevant passages", async (t) => {
  const scores = await rerankScores(QUESTION, [IRRELEVANT, RELEVANT]);
  if (scores === null) {
    t.skip("transformers package or model unavailable in this environment");
    return;
  }
  assert.equal(scores.length, 2);
  assert.ok(scores[1] > 0.9, `relevant passage should score high, got ${scores[1]}`);
  assert.ok(scores[0] < 0.1, `irrelevant passage should score low, got ${scores[0]}`);
  assert.ok(scores[1] > scores[0]);
});

test("retrieve() attaches rscore and keeps the exact-identifier pin on top", async (t) => {
  if (!(await rerankAvailable())) {
    t.skip("reranker unavailable in this environment");
    return;
  }
  const texts = [
    "Policy overview: this document describes our general company policies, our policy on working hours, and our policy on holidays.",
    "Refund policy: customers may return any item within 30 days for a full refund to the original payment method, no questions asked.",
    "The X200 reset procedure: hold the recessed button on the X200 for five seconds until it beeps twice.",
  ];
  const vectors = await embedBatch(texts);
  const index = {
    provider: "transformers",
    count: texts.length,
    records: texts.map((text, i) => ({ source: "t.txt", chunkIndex: i, text, vector: vectors[i] })),
  };
  const hits = await retrieve(index, QUESTION, 2);
  assert.ok(hits.every((h) => typeof h.rscore === "number"), "hits carry rscore");
  assert.equal(hits[0].chunkIndex, 1, "the true refund chunk wins after reranking");
  const pin = await retrieve(index, "How do I reset the X200?", 2);
  assert.equal(pin[0].chunkIndex, 2, "exact identifier pin still outranks the reranker");
  assert.equal(pin[0].exact, true);
});
