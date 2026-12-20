// Reranker: a second, slower, more careful scoring pass over the top
// candidates that hybrid search already found.
//
// Hybrid search (vector + keyword) is fast but shallow: it scores each
// chunk against the question independently and approximately. A
// cross-encoder reranker instead reads the question and one chunk
// TOGETHER as a single pair of texts and outputs one relevance score
// for the pair. That joint reading is much more accurate, but far too
// slow to run over every chunk — so it only re-orders a small pool of
// top candidates (20 by default) before the final cut.
//
// Model: Xenova/ms-marco-MiniLM-L-6-v2, a cross-encoder trained on
// Microsoft's MS MARCO passage-ranking data, run in-process through
// the same optional @huggingface/transformers dependency that already
// powers the bundled embeddings. One output number (a logit); we pass
// it through a sigmoid so scores land in 0..1.
//
// NOTE on the API: the high-level text-classification pipeline in
// @huggingface/transformers silently ignores the text_pair argument
// (verified 2026-12-20: it returned score 1.0 for relevant AND
// irrelevant passages alike, because it was scoring the query alone).
// The tokenizer + sequence-classification model used directly below
// honour the pair and separate the same passages cleanly
// (0.9976 relevant vs 0.000014 irrelevant in the same probe).
//
// Control with the RERANK environment variable:
//   RERANK=off   — never rerank
//   RERANK=on    — rerank; log a warning if the model cannot load
//   (unset)      — "auto": rerank when the transformers package is
//                  installed, stay silent and skip it otherwise.
// A failed load is never fatal: retrieval falls back to the fused
// hybrid ranking, exactly as before this feature existed.

let _model = null; // { tokenizer, model } once loaded
let _loadFailed = false;

export function rerankMode() {
  const v = (process.env.RERANK || "auto").toLowerCase();
  return ["off", "on", "auto"].includes(v) ? v : "auto";
}

async function loadReranker() {
  if (_model) return _model;
  if (_loadFailed) return null;
  try {
    const { AutoTokenizer, AutoModelForSequenceClassification } = await import(
      "@huggingface/transformers"
    );
    const name = process.env.RERANK_MODEL || "Xenova/ms-marco-MiniLM-L-6-v2";
    const tokenizer = await AutoTokenizer.from_pretrained(name);
    const model = await AutoModelForSequenceClassification.from_pretrained(name);
    _model = { tokenizer, model };
    return _model;
  } catch (err) {
    _loadFailed = true;
    if (rerankMode() === "on") {
      console.warn(`freerag: reranker requested but could not load (${err.message}). Continuing without it.`);
    }
    return null;
  }
}

// Test hook / warm-up: resolves true when the reranker is usable.
export async function rerankAvailable() {
  if (rerankMode() === "off") return false;
  return (await loadReranker()) !== null;
}

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

// Score every (question, chunkText) pair. Returns an array of 0..1
// scores aligned with `texts`, or null when the reranker is disabled
// or unavailable — callers must treat null as "keep the old order".
export async function rerankScores(question, texts) {
  if (rerankMode() === "off" || texts.length === 0) return null;
  const loaded = await loadReranker();
  if (!loaded) return null;
  const { tokenizer, model } = loaded;
  const scores = [];
  for (const text of texts) {
    // Truncate the passage side, not the question: the model input cap
    // is 512 tokens and a chunk is ~400, so this rarely bites.
    const inputs = tokenizer(question, {
      text_pair: String(text).slice(0, 4000),
      padding: true,
      truncation: true,
    });
    const out = await model(inputs);
    scores.push(sigmoid(out.logits.data[0]));
  }
  return scores;
}
