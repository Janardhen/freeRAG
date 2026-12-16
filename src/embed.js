// Embedding providers, best first:
//   openai       — OPENAI_API_KEY set (text-embedding-3-small by default)
//   ollama       — EMBED_PROVIDER=ollama, local models on the user's machine
//   transformers — bundled MiniLM model (@huggingface/transformers, an
//                  optional dependency): real semantic embeddings that run
//                  in-process. No key, no cloud, no external calls.
//   local        — built-in hashing embedder (bag-of-words hash projection).
//                  Keyword-level retrieval; the last-resort fallback so the
//                  package still works with literally nothing installed.
// Force one with EMBED_PROVIDER=openai|ollama|transformers|local.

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

let _resolved = null;

// Resolve the provider once (checking whether the bundled model is
// installed takes an import attempt). embed() awaits this on every call;
// after the first call it is just a cached string.
export async function initProvider() {
  if (_resolved) return _resolved;
  const forced = (process.env.EMBED_PROVIDER || "").toLowerCase();
  if (["openai", "ollama", "transformers", "local"].includes(forced)) {
    _resolved = forced;
  } else if (process.env.OPENAI_API_KEY) {
    _resolved = "openai";
  } else {
    try {
      await import("@huggingface/transformers");
      _resolved = "transformers";
    } catch {
      _resolved = "local";
    }
  }
  return _resolved;
}

export function provider() {
  if (_resolved) return _resolved;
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

let _extractor = null;

async function embedTransformers(text) {
  if (!_extractor) {
    const { pipeline } = await import("@huggingface/transformers");
    const model = process.env.EMBED_MODEL || "Xenova/all-MiniLM-L6-v2";
    _extractor = await pipeline("feature-extraction", model);
  }
  const out = await _extractor(text, { pooling: "mean", normalize: true });
  return Array.from(out.data);
}

export async function embed(text) {
  const p = await initProvider();
  if (p === "openai") return embedOpenAI(text);
  if (p === "ollama") return embedOllama(text);
  if (p === "transformers") return embedTransformers(text);
  return localEmbed(text);
}

export async function embedBatch(texts) {
  // Local path is synchronous-cheap; OpenAI path is called per text to keep
  // this simple and rate-limit friendly for small document sets.
  const out = [];
  for (const t of texts) out.push(await embed(t));
  return out;
}
