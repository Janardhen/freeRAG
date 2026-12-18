# freeRAG

⭐ **If freeRAG saved you time, please [star this repo on GitHub](https://github.com/Janardhen/freeRAG) — it helps other people find it, and it's free.**

**A chat bot that overlays any website and answers questions from your own PDFs — using RAG.**

Drop your PDFs into a folder, run one command, add one `<script>` tag to your site. The bot answers from your documents only, and shows its sources.

## Quick start

**Already have a Node app?** Add freeRAG to the app you already run —
no new commands, no second server:

```bash
npm i freerag
```

```js
import freerag from "freerag";

app.use(await freerag());   // reads ./chatbot, builds its index by itself
```

Drop your PDFs into a `chatbot/` folder, keep using your normal
`npm start`, and add the widget script tag (below) to your pages. The
index rebuilds itself whenever a document changes.

**No app yet?** One command does everything:

```bash
mkdir chatbot   # drop your PDFs in here
npx freerag     # builds the index and serves on http://localhost:4173
```

Then add this to any web page:

```html
<script src="http://localhost:4173/widget.js" data-api="http://localhost:4173" async></script>
```

## How it works

```
your PDFs ──► chunk ──► embed ──► chatbot/.index.json
                                        │
visitor question ──► vector search ┐
                 └─► keyword search ┴─► fused ranking ──► answer + sources
```

1. **Ingest** — every document in `chatbot/` is split into chunks and embedded into a single JSON index. No database to run. Text and markdown files are split along their own headings (each chunk knows its section, e.g. *Returns > Refunds*); PDFs use fixed-size windows.
2. **Retrieve (hybrid search)** — the question is matched two ways at once: by *meaning* (vector cosine similarity, so "money back" finds "refund policy") and by *exact words* (BM25 keyword search with stemming, so model numbers, SKUs and names match precisely). The two rankings are fused with Reciprocal Rank Fusion, and a chunk containing an exact product code from the question is pinned to the top.
3. **Answer** — the best chunks are given to the chat model with one rule: *answer only from these documents, cite your sources, and say "I don't know" when the documents don't cover it.*
4. **Widget** — a dependency-free overlay rendered in a Shadow DOM, so it never clashes with your site's CSS (and your CSS never breaks it).

## Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `EMBED_PROVIDER` | auto | `transformers` (bundled MiniLM, in-process), `ollama`, `openai`, or `local` (keyword hashing) |
| `OPENAI_API_KEY` | — | Use OpenAI embeddings + written answers |
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama server, when `EMBED_PROVIDER=ollama` |
| `EMBED_MODEL` | per provider | Embedding model |
| `CHAT_MODEL` | `gpt-4o-mini` / `llama3.1` | Answer model (OpenAI / Ollama) |
| `PORT` | `4173` | Server port |

**No API key?** That's the default path, and it's fully in-house: a
MiniLM embedding model ships with the install and runs inside the
package, so search is genuinely semantic ("money back" finds
"refund") with zero external calls. Answers quote the best-matching
passages with their sources. Add `OPENAI_API_KEY`, or
`EMBED_PROVIDER=ollama` for a fully local LLM, if you want written
answers instead. Skip the bundled model with
`npm i freerag --no-optional` for a tiny install — search then falls
back to keyword matching.

## Widget options

| Attribute | Default | Purpose |
| --- | --- | --- |
| `data-api` | same origin | Where the API server lives |
| `data-title` | `Chat` | Header text in the chat panel |
| `data-greeting` | built-in | First message shown when the panel opens |
| `data-color` | `#111827` | Accent color of the bubble and panel |

## Use as a library

```js
import freerag, { ingest, createApp } from "freerag";

app.use(await freerag());            // the usual way: mount it on your app

// …or drive the pieces yourself:
await ingest("./chatbot");
createApp("./chatbot").listen(4173);
```

## Production notes

- Put the server behind HTTPS and set `data-api` to that origin.
- The index rebuilds itself when documents change; `freerag ingest` forces a rebuild.
- The JSON index is fine up to tens of thousands of chunks. Beyond that, swap the store for a vector database — the retrieval function is one place (`src/server.js`).

## Support the project

Found this useful? Please [star the repo on GitHub](https://github.com/Janardhen/freeRAG) — it helps it get discovered — or open an issue with what you'd want next.

## License

Apache License 2.0
