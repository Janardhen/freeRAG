// Hybrid retrieval tests (transformers provider — the default).
//
// Two corpora, two failure modes of pure vector search:
//   A. Semantic: the question shares NO keywords with the passage that
//      answers it ("money back" vs a "refund policy" passage). The
//      vector leg must carry it; BM25 scores 0 and must not interfere.
//   B. Exact term: a product code ("X200") appears in exactly one of
//      several similar passages, and a code-less FAQ passage is
//      semantically CLOSER to the question. Vector-only ranks the FAQ
//      first; hybrid must rank the X200 passage #1.

import { test } from "node:test";
import assert from "node:assert/strict";
import { embed, embedBatch, cosine } from "../src/embed.js";
import { retrieve } from "../src/server.js";
import { buildBM25, bm25Scores, stem, extractIdentifiers } from "../src/bm25.js";

async function makeIndex(texts) {
  const vectors = await embedBatch(texts);
  return {
    provider: "transformers",
    count: texts.length,
    records: texts.map((text, i) => ({ source: "test.txt", chunkIndex: i, text, vector: vectors[i] })),
  };
}

async function vectorOnlyRank(index, question) {
  const qv = await embed(question);
  return index.records
    .map((r, i) => ({ i, score: cosine(qv, r.vector) }))
    .sort((a, b) => b.score - a.score)
    .map((h) => h.i);
}

const TEXTS_A = [
  "Returns and refunds: Customers who are unhappy with a purchase may return it within 30 days of delivery for a complete refund of the purchase price. Products must be unused, unopened, and in their original packaging. Refunds are issued to the original payment method within five business days.",
  "Shipping: Orders are dispatched within two business days from our Dallas warehouse. Standard delivery is free on orders over $50 and otherwise costs $4.99. Delivery usually takes three to five business days in the continental US.",
  "Warranty: Every product carries a two-year warranty covering manufacturing defects. The warranty does not cover water damage, accidental drops, or normal wear. Keep your order confirmation email as proof of purchase.",
  "Battery care: A full charge takes roughly ninety minutes over USB-C and lasts about fourteen hours of typical use. A blinking red light means the battery is below ten percent.",
];

const TEXTS_B = [
  "AquaPure X200 - indicator reset. Symptom: status light stays red after a cartridge change. Action: press and hold the recessed button inside the X200 front panel for five seconds. The X200 beeps twice and the light turns green. Applies to X200 units built after 2022; earlier X200 units use the dial reset described in the printed manual.",
  "How do I reset my purifier after replacing the filter? Press and hold the reset button for five seconds, until the indicator light turns green and the unit beeps twice. Do this after every filter change so the reminder counter restarts from zero.",
  "AquaPure X100 - indicator reset. Symptom: status light stays red after a cartridge change. Action: turn the X100 dial to the reset mark and wait for a single beep. The light turns green. Applies to all X100 units.",
  "AquaPure X300 - indicator reset. Symptom: status light stays red after a cartridge change. Action: use the X300 app, open Settings, and tap Reset Filter Life. The light turns green. Applies to all X300 units.",
  "Warranty: Every AquaPure purifier carries a two-year warranty covering manufacturing defects. The warranty does not cover filter cartridges, which are consumable parts.",
];

test("A: semantic query with zero keyword overlap — refund passage in hybrid top 2", async () => {
  const index = await makeIndex(TEXTS_A);
  const q = "Can I get my money back if I change my mind?";
  // Sanity: the keyword leg really has nothing to work with here.
  const b = bm25Scores(buildBM25(index.records), q);
  assert.equal(b[0], 0, "refund passage must have zero BM25 overlap for this test to mean anything");
  const hits = await retrieve(index, q);
  const rank = hits.findIndex((h) => h.chunkIndex === 0);
  assert.ok(rank >= 0 && rank < 2, `refund passage ranked ${rank + 1}, expected top 2`);
});

test("B: exact product code — vector-only prefers the distractor, hybrid ranks the X200 passage #1", async () => {
  const index = await makeIndex(TEXTS_B);
  const q = "How do I reset the X200 after replacing the filter?";
  const vRank = await vectorOnlyRank(index, q);
  assert.equal(vRank[0], 1, "precondition: vector-only must rank the code-less FAQ passage first");
  assert.ok(vRank.indexOf(0) > 0, "precondition: vector-only must miss the X200 passage at #1");
  const hits = await retrieve(index, q);
  assert.equal(hits[0].chunkIndex, 0, "hybrid must rank the X200 passage #1");
  assert.equal(hits[0].exact, true, "the win must come with the identifier pin engaged");
});

test("stemmer folds word variants together, and never touches digit tokens", () => {
  assert.equal(stem("refunded"), "refund");
  assert.equal(stem("refunds"), "refund");
  assert.equal(stem("refunding"), "refund");
  assert.equal(stem("running"), "run");
  assert.equal(stem("quickly"), "quick");
  assert.equal(stem("x200"), "x200");
  assert.equal(stem("e4021"), "e4021");
});

test("BM25 with stemming: a typo'd 'refunded' in the doc still matches query 'refund'", () => {
  const records = [
    { source: "t", chunkIndex: 0, text: "If a payment fails twice, the amount is refunded to the original card within five days.", vector: [] },
    { source: "t", chunkIndex: 1, text: "Our office is open on weekdays from nine to five.", vector: [] },
  ];
  const scores = bm25Scores(buildBM25(records), "refund");
  assert.ok(scores[0] > 0, `expected a positive BM25 score, got ${scores[0]}`);
  assert.equal(scores[1], 0);
});

test("identifiers are extracted whole and joined", () => {
  const ids = extractIdentifiers("Order SKU-4829 or see model X200 and part E4021.");
  assert.ok(ids.has("sku-4829"));
  assert.ok(ids.has("sku4829"));
  assert.ok(ids.has("x200"));
  assert.ok(ids.has("e4021"));
  assert.ok(!ids.has("model"), "plain words are not identifiers");
});

test("identifier typed without its hyphen still pins the passage that has it", async () => {
  const texts = [
    "Bracket compatibility: The wall bracket for this television is part SKU-4829. It fits panels from 32 to 55 inches and includes all mounting screws.",
    "Bracket compatibility: Measure your panel's VESA pattern before ordering any wall bracket. Most televisions use 200x200 or 400x400 patterns. Check the manual for your exact pattern and screw length.",
  ];
  const index = await makeIndex(texts);
  const hits = await retrieve(index, "Which bracket is sku4829?");
  assert.equal(hits[0].chunkIndex, 0);
  assert.equal(hits[0].exact, true);
});

test("edge cases: zero-overlap and punctuation-only queries do not crash", async () => {
  const index = await makeIndex(TEXTS_A);
  const a = await retrieve(index, "zebra quantum banana hammock");
  assert.ok(Array.isArray(a) && a.length > 0);
  const b = await retrieve(index, "?!? ...");
  assert.ok(Array.isArray(b) && b.length > 0);
  assert.deepEqual(await retrieve({ records: [] }, "anything"), []);
});
