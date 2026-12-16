// Embedding providers.
//
// If OPENAI_API_KEY is set, use OpenAI embeddings (text-embedding-3-small
// by default). Otherwise fall back to a local hashing embedder so the
// package works — and can be demoed and tested — with zero API keys.
// The local embedder is a bag-of-words hash projection: good enough for
// keyword-style retrieval, NOT a substitute for real semantic embeddings.

const DIM = 512;

function tokenize(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g) || [];
}

export function localEmbed(text) {
  const vec = new Float32Array(DIM);
  for (const tok of tokenize(text)) {
    // FNV-1a hash -> bucket + sign, so collisions partly cancel out.
    let h = 0x811c9dc5;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    const bucket = Math.abs(h) % DIM;
    vec[bucket] += h % 2 === 0 ? 1 : -1;
  }
  return Array.from(vec);
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function provider() {
  if (process.env.EMBED_PROVIDER) return process.env.EMBED_PROVIDER;
  if (process.env.OPENAI_API_KEY) return "openai";
  return "local";
}

export function usingOpenAI() {
  return provider() === "openai";
}

export function usingLLM() {
  return provider() === "openai" || provider() === "ollama";
}

async function embedOpenAI(text) {
  const model = process.env.EMBED_MODEL || "text-embedding-3-small";
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({ model, input: text }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI embeddings failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return data.data[0].embedding;
}

async function embedOllama(text) {
  const host = process.env.OLLAMA_HOST || "http://localhost:11434";
  const model = process.env.EMBED_MODEL || "nomic-embed-text";
  const res = await fetch(`${host}/api/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt: text }),
  });
  if (!res.ok) {
    throw new Error(`Ollama embeddings failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return data.embedding;
}

export async function embed(text) {
  const p = provider();
  if (p === "openai") return embedOpenAI(text);
  if (p === "ollama") return embedOllama(text);
  return localEmbed(text);
}

export async function embedBatch(texts) {
  // Local path is synchronous-cheap; OpenAI path is called per text to keep
  // this simple and rate-limit friendly for small document sets.
  const out = [];
  for (const t of texts) out.push(await embed(t));
  return out;
}
