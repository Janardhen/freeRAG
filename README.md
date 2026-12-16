# freeRAG

**A chat bot that overlays any website and answers questions from your own PDFs — using RAG.**

Drop your PDFs into a folder, run one command, add one `<script>` tag to your site. The bot answers from your documents only, and shows its sources.

## Quick start

```bash
npm install -g freerag

# 1. Make a folder for your documents (any .pdf, .txt or .md)
mkdir chatbot
#    ...copy your PDFs into ./chatbot

# 2. Build the search index
freerag ingest

# 3. Serve the widget + API  (http://localhost:4173)
freerag serve
```

Then add this to any web page:

```html
<script src="http://localhost:4173/widget.js"
        data-api="http://localhost:4173"
        data-title="Ask us anything"
        async></script>
```

A floating chat button appears in the bottom-right corner. That's it.

## How it works

```
your PDFs ──► chunk ──► embed ──► chatbot/.index.json
                                        │
visitor question ──► embed ──► top matching chunks ──► LLM answer + sources
```

1. **Ingest** — every document in `chatbot/` is split into overlapping chunks and embedded into a single JSON index. No database to run.
2. **Retrieve** — a question is embedded and matched against the chunks by cosine similarity.
3. **Answer** — the best chunks are given to the chat model with one rule: *answer only from these documents, cite your sources, and say "I don't know" when the documents don't cover it.*
4. **Widget** — a dependency-free overlay rendered in a Shadow DOM, so it never clashes with your site's CSS (and your CSS never breaks it).

## Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | — | Enables semantic embeddings + written answers |
| `EMBED_MODEL` | `text-embedding-3-small` | Embedding model |
| `CHAT_MODEL` | `gpt-4o-mini` | Answer model |
| `PORT` | `4173` | Server port |

**No API key?** It still runs. Without a key the package falls back to a local hashing embedder and extractive answers (it returns the best-matching passages verbatim). Good for a demo; set a key for real semantic search and natural answers.

## Widget options

| Attribute | Default | Purpose |
| --- | --- | --- |
| `data-api` | same origin | Where the API server lives |
| `data-title` | `Chat` | Header text in the chat panel |
| `data-greeting` | built-in | First message shown when the panel opens |

## Use as a library

```js
import { ingest } from "freerag/src/ingest.js";
import { createApp } from "freerag/src/server.js";

await ingest("./chatbot");
createApp("./chatbot").listen(4173);
```

## Production notes

- Put the server behind HTTPS and set `data-api` to that origin.
- Re-run `freerag ingest` whenever your documents change.
- The JSON index is fine up to tens of thousands of chunks. Beyond that, swap the store for a vector database — the retrieval function is one place (`src/server.js`).

## License

Apache License 2.0
