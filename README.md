# freeRAG

⭐ **If freeRAG saved you time, please [star this repo on GitHub](https://github.com/Janardhen/freeRAG) — it helps other people find it, and it's free.**

**A chat bot that overlays any website and answers questions from your own documents — your PDFs, or your whole website — using RAG.**

Drop your PDFs into a folder — or just point it at a website and it crawls the site itself. Run one command, add one `<script>` tag to your site. The bot answers from your documents only, and shows its sources.

**New in 0.4.0:**
- **Website crawl** — point freeRAG at a web address and it indexes the page, or the whole site via its sitemap. No more collecting PDFs by hand. Paid chatbots charge per page and per source for this; here it's a text file with one address per line.
- **Doctor** — `freerag doctor` tests your own chatbot before your visitors do: it generates probe questions from your documents, checks whether search finds the right passages, and writes a health report (score, weak sources, questions visitors rated down).
- **Reranker** — a local cross-encoder model re-reads the top search results together with each question and re-orders them by true relevance. Runs in-process, no API key, no per-query fee — the step hosted RAG platforms charge for, included free.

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

**No PDFs? Index a website instead.** List web addresses in `chatbot/urls.txt` — one per line. An address can be a single page, or a whole site: when the site publishes a sitemap (most do, at `/sitemap.xml`), every page in it is fetched and indexed like a document, and answers cite the live page URL.

```bash
npx freerag crawl https://docs.example.com   # adds the address to chatbot/urls.txt and indexes it
```

Crawl limits, on purpose: same site only, at most 50 pages per address (`CRAWL_MAX_PAGES`), 15-second timeout per page, and failed pages are reported and skipped — never fatal.

**Check your chatbot before visitors do:**

```bash
npx freerag doctor   # writes chatbot/doctor-report.md
```

Doctor builds probe questions out of your own documents, runs them through the same search the live server uses, and reports a 0–100 health score: how often the right passage ranks #1 or in the top 4, your weakest sources, chunks no probe could find, and any questions visitors rated down in feedback.

## How it works

```
your PDFs ──► chunk ──► embed ──► chatbot/.index.json
                                        │
visitor question ──► vector search ┐
                 └─► keyword search ┴─► fused ranking ──► answer + sources
```

1. **Ingest** — every document in `chatbot/` is split into chunks and embedded into a single JSON index. No database to run. Text and markdown files are split along their own headings (each chunk knows its section, e.g. *Returns > Refunds*); PDFs use fixed-size windows.
2. **Retrieve (hybrid search + rerank)** — the question is matched two ways at once: by *meaning* (vector cosine similarity, so "money back" finds "refund policy") and by *exact words* (BM25 keyword search with stemming, so model numbers, SKUs and names match precisely). The two rankings are fused with Reciprocal Rank Fusion, and a chunk containing an exact product code from the question is pinned to the top. Then a **cross-encoder reranker** (a small model that reads the question and each candidate chunk *together*) re-orders the top 20 by true relevance — in-process, using the same bundled-model library as the embeddings. Set `RERANK=off` to skip it; if the model can't load, retrieval simply keeps the fused ranking.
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
| `RERANK` | auto | `off` disables the cross-encoder reranker; `on` warns if it can't load; unset = use it when the bundled model library is installed |
| `RERANK_MODEL` | `Xenova/ms-marco-MiniLM-L-6-v2` | Cross-encoder model for reranking |
| `RERANK_POOL` | `20` | How many top candidates the reranker re-orders |
| `CRAWL_MAX_PAGES` | `50` | Max pages fetched per address in `urls.txt` |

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
import freerag, { ingest, createApp, crawlSite, runDoctor } from "freerag";

app.use(await freerag());            // the usual way: mount it on your app

// …or drive the pieces yourself:
await ingest("./chatbot");
createApp("./chatbot").listen(4173);

const pages = await crawlSite("https://docs.example.com");  // fetch a site's pages as documents
const report = await runDoctor("./chatbot");                // self-test a built index (score, weak sources)
```

## Production notes

- Put the server behind HTTPS and set `data-api` to that origin.
- The index rebuilds itself when documents change; `freerag ingest` forces a rebuild.
- The JSON index is fine up to tens of thousands of chunks. Beyond that, swap the store for a vector database — the retrieval function is one place (`src/server.js`).

## Support the project

Found this useful? Please [star the repo on GitHub](https://github.com/Janardhen/freeRAG) — it helps it get discovered — or open an issue with what you'd want next.

## License

Apache License 2.0
