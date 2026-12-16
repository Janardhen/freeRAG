// Chunking tests: heading-aware splitting for text/markdown, the
// fixed-size fallback, and backward compatibility of loadIndex with
// index files written before the `heading` field existed.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chunkDocument } from "../src/ingest.js";
import { loadIndex, retrieve } from "../src/server.js";

const MD = `# Acme Support

Welcome to the Acme help pages. This introduction explains how the
knowledge base is organised and where to find things.

## Returns

You can return any item within 30 days of delivery. Items must be
unused and in the original packaging.

### Refunds

Refunds are issued to the original payment method within five
business days of us receiving the item. Gift purchases are refunded
as store credit.

## Shipping

Orders ship within two business days. Standard shipping is free
over $50 and otherwise costs $4.99.
`;

test("markdown: chunks carry their heading path and respect the size cap", () => {
  const chunks = chunkDocument(MD, ".md");
  assert.ok(chunks.length >= 3, `expected several chunks, got ${chunks.length}`);
  const refund = chunks.find((c) => c.text.includes("store credit"));
  assert.ok(refund, "refund chunk exists");
  assert.equal(refund.heading, "Acme Support > Returns > Refunds");
  const shipping = chunks.find((c) => c.text.includes("$4.99"));
  assert.equal(shipping.heading, "Acme Support > Shipping");
  for (const c of chunks) {
    assert.ok(c.text.length <= 512 * 4 + 40, `chunk over the 512-token cap: ${c.text.length} chars`);
  }
});

test("heading-less text falls back to the fixed splitter with no heading", () => {
  const text = "Just a long paragraph of prose with no structure at all. ".repeat(60);
  const chunks = chunkDocument(text, ".txt");
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.heading === null));
});

test("PDF input always uses the fixed splitter", () => {
  const chunks = chunkDocument(MD, ".pdf");
  assert.ok(chunks.every((c) => c.heading === null));
});

test("old index files (no heading field anywhere) still load and retrieve", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freerag-oldindex-"));
  const records = [
    { source: "a.txt", chunkIndex: 0, text: "You can return any widget within 30 days for a full refund.", vector: new Array(384).fill(0.01) },
    { source: "a.txt", chunkIndex: 1, text: "Orders ship within two business days from Dallas.", vector: new Array(384).fill(0.02) },
  ];
  fs.writeFileSync(
    path.join(dir, ".index.json"),
    JSON.stringify({ createdAt: new Date().toISOString(), provider: "transformers", count: 2, records }),
  );
  const index = loadIndex(dir);
  assert.equal(index.count, 2);
  const hits = await retrieve(index, "How do returns work?");
  assert.ok(hits.length > 0, "retrieval over an old-format index must work");
});
