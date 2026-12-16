// BM25 keyword index over the chunk texts.
//
// Built in memory when an index is loaded (see loadIndex in server.js),
// from the texts already stored in chatbot/.index.json — so indexes
// written by older versions keep working unchanged; nothing extra is
// stored on disk. Retrieval fuses this ranking with the vector ranking
// (Reciprocal Rank Fusion, in server.js): vectors catch meaning
// ("money back" -> "refund policy"), BM25 catches exact terms that
// embeddings blur (model numbers, SKUs, names).
//
// The keyword leg uses a light analyzer — lowercase, tokenize, stem —
// because documents and questions rarely use the same word form
// ("refunded" in a typo'd manual must still match "refund"). The
// vector leg always sees the raw, unmodified query.

// --- Analyzer ---------------------------------------------------------------

// Lowercase alphanumeric tokens. Tokens shorter than 3 chars are dropped
// UNLESS they contain a digit — "x2", "4k", "360" are exactly the kind
// of token a visitor types when they mean one specific product.
export function tokenize(text) {
  const raw = (text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  return raw.filter((t) => t.length >= 3 || /\d/.test(t));
}

const VOWEL = /[aeiou]/;

// Minimal suffix-stripping stemmer (Porter-lite). Just enough to fold
// the common English variants together: plurals, -ing/-ed/-ly, -ness,
// -ful, -ies, -ational and friends. Tokens containing digits are never
// stemmed — model numbers and SKUs must survive intact.
export function stem(word) {
  if (word.length <= 3 || /\d/.test(word)) return word;
  let w = word;
  // Step 1a: plurals
  if (w.endsWith("sses")) w = w.slice(0, -2); // caresses -> caress
  else if (w.endsWith("ies")) w = w.slice(0, -2); // ponies -> poni
  else if (w.endsWith("ss")) { /* keep */ }
  else if (w.endsWith("s")) w = w.slice(0, -1);
  // Step 1b: -ed / -ing (only when the remaining stem has a vowel)
  let trimmed = false;
  if (w.endsWith("eed")) {
    if (w.length > 4) w = w.slice(0, -1); // agreed -> agree
  } else if (w.endsWith("ing") && VOWEL.test(w.slice(0, -3))) {
    w = w.slice(0, -3);
    trimmed = true;
  } else if (w.endsWith("ed") && VOWEL.test(w.slice(0, -2))) {
    w = w.slice(0, -2);
    trimmed = true;
  }
  if (trimmed) {
    if (/(at|bl|iz)$/.test(w)) w += "e"; // conflat(ed) -> conflate
    else if (/([^aeiouylsz])\1$/.test(w)) w = w.slice(0, -1); // hopp(ing) -> hop
    else if (w.length === 3 && /[^aeiou][aeiou][^aeiouwxy]$/.test(w)) w += "e"; // fil(ing) -> file
  }
  // Step 1c / 2 / 3-lite: common derivational suffixes
  if (w.endsWith("ational")) w = w.slice(0, -7) + "ate"; // relational -> relate
  else if (w.endsWith("fulness")) w = w.slice(0, -7) + "ful";
  else if (w.endsWith("ousness")) w = w.slice(0, -7) + "ous";
  else if (w.endsWith("iveness")) w = w.slice(0, -7) + "ive";
  else if (w.endsWith("tional")) w = w.slice(0, -6) + "tion";
  else if (w.endsWith("ness") && w.length > 6) w = w.slice(0, -4);
  else if (w.endsWith("ful") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ly") && w.length > 5) w = w.slice(0, -2); // quickly -> quick
  return w;
}

// Full BM25-side analysis: tokenize + stem. Identifier tokens are added
// separately (unstemmed) by buildBM25 / bm25Scores.
export function analyze(text) {
  return tokenize(text).map(stem);
}

// --- Identifiers --------------------------------------------------------------

// SKU-like tokens: hyphen/underscore-joined forms containing a digit
// ("SKU-4829", "X200-F") and standalone letter+digit tokens ("X200",
// "E4021"). Returned normalized to lowercase, in BOTH the whole form
// (separators kept) and the joined form (separators removed), so a
// query typed either way matches.
export function extractIdentifiers(text) {
  const ids = new Set();
  const add = (raw) => {
    const whole = raw.toLowerCase();
    ids.add(whole);
    ids.add(whole.replace(/[-_]/g, ""));
  };
  for (const m of (text || "").match(/[a-z0-9]+(?:[-_][a-z0-9]+)+/gi) || []) {
    if (/\d/.test(m)) add(m);
  }
  for (const m of (text || "").match(/[a-z0-9]+/gi) || []) {
    if (m.length >= 3 && /[a-z]/i.test(m) && /\d/.test(m)) add(m);
  }
  return ids;
}

// --- Index --------------------------------------------------------------------

// Precompute per-chunk term frequencies and corpus-wide document
// frequencies / inverse document frequencies. The indexed text for a
// chunk is its heading path (when ingest recorded one) plus its text,
// so a chunk from "Returns > Refunds" matches "returns" even when the
// body never repeats the word.
export function buildBM25(records) {
  const n = records.length;
  const df = new Map();
  const docs = records.map((r) => {
    const indexed = r.heading ? `${r.heading} ${r.text || ""}` : r.text;
    const tf = new Map();
    for (const t of analyze(indexed)) tf.set(t, (tf.get(t) || 0) + 1);
    // Identifiers are indexed whole (and joined) in addition to the
    // split parts the analyzer already produced.
    const ids = extractIdentifiers(indexed);
    for (const id of ids) tf.set(id, (tf.get(id) || 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    return { tf, ids, len: [...tf.values()].reduce((a, b) => a + b, 0) };
  });
  const avgdl = n ? docs.reduce((sum, d) => sum + d.len, 0) / n : 0;
  const idf = new Map();
  for (const [term, d] of df) {
    // Non-negative IDF variant: rare terms weigh the most, a term in
    // every chunk weighs ~0, never negative.
    idf.set(term, Math.log(1 + (n - d + 0.5) / (d + 0.5)));
  }
  return { docs, idf, avgdl, n };
}

// Lucene's BM25 defaults.
const K1 = 1.2;
const B = 0.75;

// Score every chunk against the query. Returns an array parallel to the
// records passed to buildBM25; chunks sharing no query term score 0.
export function bm25Scores(stats, query) {
  const scores = new Array(stats.n).fill(0);
  if (!stats.n || !stats.avgdl) return scores;
  const terms = new Set(analyze(query));
  // Identifier whole/joined forms join the query terms unstemmed.
  for (const id of extractIdentifiers(query)) terms.add(id);
  for (const term of terms) {
    const idf = stats.idf.get(term);
    if (idf === undefined) continue;
    for (let i = 0; i < stats.n; i++) {
      const doc = stats.docs[i];
      const f = doc.tf.get(term);
      if (!f) continue;
      const denom = f + K1 * (1 - B + (B * doc.len) / stats.avgdl);
      scores[i] += idf * ((f * (K1 + 1)) / denom);
    }
  }
  return scores;
}
