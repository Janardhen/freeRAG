// Doctor tests: build a small real index with the offline local
// provider, then verify the self-test finds its own content, scores
// it, and formats a report. RERANK is off so the doctor measures the
// base hybrid retrieval deterministically.

process.env.EMBED_PROVIDER = "local";
process.env.RERANK = "off";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ingest } from "../src/ingest.js";
import { runDoctor, formatReport, buildProbes, probeSentence, doctor } from "../src/doctor.js";

const REFUNDS = `# Acme Support

## Refunds

Refunds are issued to the original payment method within five business days of us receiving the returned item at our warehouse.

Customers can request a full refund within thirty days of delivery, provided the item is unused and in its original packaging.

## Warranty

Every Acme product carries a two year warranty covering manufacturing defects, premature component failure, and workmanship problems.

The warranty does not cover accidental damage, water immersion, or consumable parts such as filter cartridges and batteries.
`;

const SHIPPING = `# Shipping

Orders leave our warehouse within two business days of payment confirmation, Monday through Friday excluding public holidays.

Standard shipping is free for orders over fifty dollars and otherwise costs four dollars ninety nine cents per parcel.

Express delivery is available in most metropolitan areas and arrives within one to two business days for an additional fee.
`;

test("probeSentence picks a real, distinctive sentence", () => {
  const s = probeSentence(REFUNDS);
  assert.ok(s && s.length >= 50, `probe sentence too short: ${s}`);
});

test("doctor runs against a real index and reports a healthy score", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freerag-doctor-"));
  fs.writeFileSync(path.join(dir, "support.md"), REFUNDS);
  fs.writeFileSync(path.join(dir, "shipping.md"), SHIPPING);
  const index = await ingest(dir);

  const probes = buildProbes(index);
  assert.ok(probes.length >= 2, `expected several probes, got ${probes.length}`);
  assert.ok(probes.every((p) => p.question.length >= 40));

  const report = await runDoctor(dir);
  assert.equal(report.sources, 2);
  assert.ok(report.chunks >= 2);
  assert.ok(report.probes >= 2);
  assert.ok(report.hitAtK >= 0.5, `hit@4 too low: ${report.hitAtK}`);
  assert.ok(report.score >= 50, `score too low: ${report.score}`);
  assert.ok(["Healthy", "Usable, with weak spots", "Needs work"].includes(report.verdict));

  const text = formatReport(report);
  assert.match(text, /freeRAG Doctor report/);
  assert.match(text, /Health score: \d+\/100/);
});

test("regression: doctor-report.md is never indexed as a document", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freerag-doctor-reg-"));
  fs.writeFileSync(path.join(dir, "support.md"), REFUNDS);
  const first = await ingest(dir);
  await doctor(dir); // writes doctor-report.md into the same folder
  assert.ok(fs.existsSync(path.join(dir, "doctor-report.md")));
  const second = await ingest(dir);
  assert.equal(second.count, first.count, "chunk count must not grow after a doctor run");
  assert.ok(
    !second.records.some((r) => r.source === "doctor-report.md"),
    "the report must not become a source",
  );
});

test("doctor surfaces down-rated visitor questions from feedback.jsonl", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freerag-doctor-fb-"));
  fs.writeFileSync(path.join(dir, "support.md"), REFUNDS);
  await ingest(dir);
  fs.writeFileSync(
    path.join(dir, "feedback.jsonl"),
    JSON.stringify({ at: "2026-12-20T00:00:00Z", question: "Do you ship to Alaska?", answer: "...", rating: "down" }) + "\n" +
    JSON.stringify({ at: "2026-12-20T00:01:00Z", question: "What is a refund?", answer: "...", rating: "up" }) + "\n",
  );
  const report = await runDoctor(dir);
  assert.deepEqual(report.downRated, ["Do you ship to Alaska?"]);
});
