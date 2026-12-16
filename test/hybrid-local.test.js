// Hybrid retrieval with the "local" hashing provider forced on: the
// weakest vector leg. BM25 + the identifier pin must carry retrieval
// when the embeddings are little more than keyword hashes.
// (Separate file because the provider resolves once per process.)

process.env.EMBED_PROVIDER = "local";

import { test } from "node:test";
import assert from "node:assert/strict";
import { embedBatch } from "../src/embed.js";
import { retrieve } from "../src/server.js";

const TEXTS = [
  "AquaPure X200 - indicator reset. Symptom: status light stays red after a cartridge change. Action: press and hold the recessed button inside the X200 front panel for five seconds. The X200 beeps twice and the light turns green. Applies to X200 units built after 2022.",
  "How do I reset my purifier after replacing the filter? Press and hold the reset button for five seconds, until the indicator light turns green and the unit beeps twice. Do this after every filter change so the reminder counter restarts from zero.",
  "AquaPure X100 - indicator reset. Symptom: status light stays red after a cartridge change. Action: turn the X100 dial to the reset mark and wait for a single beep. The light turns green. Applies to all X100 units.",
  "Warranty: Every AquaPure purifier carries a two-year warranty covering manufacturing defects. The warranty does not cover filter cartridges, which are consumable parts.",
];

test("local provider: hybrid still ranks the X200 passage #1 for an X200 query", async () => {
  const vectors = await embedBatch(TEXTS);
  const index = {
    provider: "local",
    count: TEXTS.length,
    records: TEXTS.map((text, i) => ({ source: "t.txt", chunkIndex: i, text, vector: vectors[i] })),
  };
  const hits = await retrieve(index, "How do I reset the X200 after replacing the filter?");
  assert.equal(hits[0].chunkIndex, 0);
  assert.equal(hits[0].exact, true);
  const zero = await retrieve(index, "zebra quantum banana hammock");
  assert.ok(Array.isArray(zero) && zero.length > 0, "zero-overlap query must not crash");
});
