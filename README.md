# SciFact Claim Checker

A local retrieval and verification service for **5,183 scientific abstracts**. Enter a claim to see a verdict, the papers behind it and the passages the model used. The backend can switch between a local LLM and a sentence-level natural language inference (NLI) model while keeping retrieval fixed.

**TypeScript · NestJS · PostgreSQL · pgvector · Python · FastAPI · Ollama**

[Demo video](https://drive.google.com/file/d/1WGNBQXO6gQuAigsr7gPprqSKWOFivYpv/view?usp=sharing) · [Run locally](#run-locally) · [How it works](#how-it-works) · [Evaluation report](docs/IMPROVEMENT-REPORT.md) · [Tests](#run-the-tests)

## What changed when I switched models?

The baseline found relevant papers but often misread evidence that contradicted the claim. I kept the same retrieval pipeline and compared two ways of judging the top three sources on **120 development claims**, 40 per verdict. I tuned the NLI thresholds on the training split.

| Metric | [Llama 3.2 baseline](docs/eval/runs/dev-baseline-llm-k3.summary.json) | [Tuned NLI verifier](docs/eval/runs/dev-iter2-nli-tuned-k3.summary.json) |
| --- | ---: | ---: |
| Macro-F1 | 0.401 | **0.579** |
| Accuracy | 45.0% | **58.3%** |
| Median latency | 6.6 s | **3.1 s** |
| 95th percentile latency | 12.8 s | **7.5 s** |
| Correctly identified contradictions | 5 of 40 | **22 of 40** |
| Correctly identified supported claims | **35 of 40** | 17 of 40 |

The verifier caught more contradictions but missed more supported claims. A single sentence can leave out evidence that only makes sense across several sentences. The result is useful for **finding evidence to inspect**, with limited reliability as an automated judge.

The [full report](docs/IMPROVEMENT-REPORT.md) covers uncertainty, failure cases and hardware. The paired 95% bootstrap interval for the macro-F1 gain was +0.055 to +0.291. Latencies are local measurements on the recorded setup.

![Claim checker showing the verdict, abstract ID and similarity for each source](docs/ui.jpg)

## Run locally

Start with a fresh clone, Node.js 24, Docker Compose and [Ollama](https://ollama.com) running locally. The repository includes the dataset. These commands use a POSIX shell. PowerShell users can replace `cp` with `Copy-Item` and use the Windows verifier commands below.

```sh
git clone https://github.com/Kzen07/scifact-rag.git
cd scifact-rag
cp .env.example .env
docker compose up -d --wait
ollama pull nomic-embed-text
cd backend
npm ci
npm run db:migrate
npm run corpus:index
```

The database listens on port 5433. The indexer embeds the abstracts on the first run and skips unchanged documents on later runs. Keep the terminal in `backend/`.

### Choose a verdict engine

**Option A · NLI verifier.** The supplied [.env.example](.env.example) selects `VERDICT_ENGINE=nli`. Ollama generates the embeddings. A separate Python service scores the evidence. In a second terminal, start from the repository root with Python 3.13.

```sh
cd verifier
python3.13 -m venv .venv
.venv/bin/python -m pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn server:app --port 8001
```

<details>
<summary>Windows PowerShell commands for the verifier</summary>

```powershell
cd verifier
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn server:app --port 8001
```

</details>

The [verifier](verifier/README.md) downloads model weights on first use. Leave it running. You can check [its health endpoint](http://localhost:8001/health) separately.

**Option B · LLM baseline.** Set `VERDICT_ENGINE=llm` in the repository root's `.env` and run `ollama pull llama3.2:3b`. This path only needs Ollama and PostgreSQL. If the variable is missing, the [configuration schema](backend/src/config/env.ts) falls back to `llm`.

### Start the API and check a claim

Run `npm start` from `backend/` in the first terminal. Open [the local UI](http://localhost:3000/) and choose an example, or use the API from another terminal.

```sh
curl http://localhost:3000/health
curl http://localhost:3000/ready
curl -X POST http://localhost:3000/api/check \
  -H 'Content-Type: application/json' \
  -d '{"claim":"ALDH1 expression is associated with better breast cancer outcomes."}'
```

`/health` checks the process. `/ready` checks the database and pgvector. A successful claim request also exercises the embedding service and, when relevant evidence is available, the selected judge.

The [controller](backend/src/rag/rag.controller.ts) accepts a trimmed claim of 10–1,000 characters. Inspect `engine`, `verdict` and `sources` in the response. Each source includes its original document ID, similarity, relation to the claim and citation flag. The API reports a model provider failure as HTTP 503.

<details>
<summary>Example response from the LLM baseline, shortened</summary>

```json
{
  "verdict": "CONTRADICT",
  "explanation": "...",
  "sources": [
    { "ref": 1, "docId": "45638119", "similarity": 0.867, "relation": "CONTRADICTS",
      "finding": "ALDH1 is associated with poor clinical outcome", "cited": true, "title": "...", "text": "..." },
    { "ref": 2, "docId": "878526", "similarity": 0.716, "relation": "NOT_ENOUGH_INFO", "cited": false, "...": "..." }
  ],
  "retrieval": { "candidates": 10, "belowThreshold": 7, "minSimilarity": 0.7, "topSimilarity": 0.867 },
  "llm": { "model": "llama3.2:3b", "promptTokens": 1160, "completionTokens": 228 },
  "timingsMs": { "retrieval": 85, "llm": 20490, "total": 20576 }
}
```

</details>

## How it works

```mermaid
flowchart TD
    Q["Claim"] --> E["Ollama embedding"]
    E --> R["pgvector cosine search"]
    R --> C{"Relevant context?"}
    C -->|No| N["Insufficient evidence"]
    C -->|Yes| J{"Verdict engine"}
    J -->|nli| V["Score sentences"]
    J -->|llm| L["Judge each abstract"]
    L --> D["Resolve verdict and citations"]
    V --> D
```

| Stage | Engineering decision |
| --- | --- |
| [Indexing](backend/src/indexing/indexing.service.ts) | Embed pending documents before the database transaction. A failed model call leaves the batch ready for a retry. |
| [Retrieval](backend/src/retrieval/retrieval.service.ts) | Run exact cosine search over 768-dimensional vectors. The small corpus keeps a sequential scan practical. |
| [Context selection](backend/src/rag/rag.context.ts) | Start with ten candidates. Apply the 0.70 similarity threshold, token budget and three-source limit. Return `NOT_ENOUGH_INFO` without calling the judge if nothing qualifies. |
| [Verification](backend/src/rag/rag.service.ts) | The NLI path scores sentences and applies an additional 0.78 similarity gate. The LLM path requests a structured judgment for each source. |
| [Verdict and citations](backend/src/rag/rag.verdict.ts) | Resolve conflicting NLI judgments by confidence, with retrieval rank as a tie-breaker. The LLM path uses retrieval rank. Only retrieved references can be cited. |

### Indexing and retries

[The index plan](backend/src/indexing/indexing.plan.ts) compares stable document IDs, content hashes and the embedding model. The indexer preserves external IDs so evaluation can compare retrieved papers with the original labels. It reads the corpus separately from the labelled claims.

| Input | Action | Document version |
| --- | --- | --- |
| New document | Embed and insert | 1 |
| Changed content | Replace chunks in one transaction | Increment |
| Missing vectors or different embedding model | Re-embed | Preserve |
| Same content and model | Skip | Preserve |

From `backend/`, run `npm run corpus:index -- --dry-run` to inspect changes. Use `--force` when you change chunking rules or embedding prefixes because the content hash excludes those settings. The indexer reports missing documents and removes them only when explicitly run with `--prune`.

<details>
<summary>Implementation notes, indexing sequence and version information</summary>

The indexer uses `search_document` and `search_query` prefixes for the embedding model. The conservative token estimate splits three abstracts into two chunks and keeps 5,180 whole. See the [measurements](docs/measurements.md) for the tokenizer checks.

The [shared HTTP client](backend/src/providers/openai-compatible.ts) retries transient failures with backoff and jitter. Both embeddings and chat use an OpenAI-compatible API.

```mermaid
sequenceDiagram
    participant CLI as CLI (index-corpus)
    participant S as IndexingService
    participant F as corpus.jsonl
    participant DB as PostgreSQL + pgvector
    participant E as EmbeddingsClient
    participant O as Ollama

    CLI->>S: run(options)
    S->>F: read and validate, compute content hashes
    S->>DB: load state (id, hash, version, model), one query
    S->>S: plan: new / changed / reembed / unchanged
    loop each pending batch
        S->>S: chunk (split only if over the limit)
        S->>E: embedDocuments(texts)
        E->>O: POST /v1/embeddings with "search_document: " prefix
        O-->>E: vectors (validated: count and size 768)
        S->>DB: one transaction: upsert documents, delete old chunks, insert new
    end
    S-->>CLI: report
```

### Versions and database schema

| Component | Choice | Version verified |
|---|---|---|
| Runtime | Node.js | 24.11 |
| Backend | NestJS (ESM) | 12 |
| Database | PostgreSQL + pgvector, `vector(768)`, cosine distance | 17.12 + 0.8.7 |
| ORM and migrations | Drizzle ORM + drizzle-kit | 0.45 / 0.31 |
| Embeddings | `nomic-embed-text` via Ollama, 768 dimensions | Ollama 0.40 |
| LLM | `llama3.2:3b` via Ollama | Ollama 0.40 |
| Infrastructure | Docker Compose (database) | Docker 29.6 |
| Tests and lint | Vitest, oxlint | 4 / 1 |

The [Drizzle schema](backend/src/database/schema.ts) defines two main tables.

| Table | Key columns |
|---|---|
| `documents` | `id` (stable), `source`, `external_id` (original id), `title`, `content`, `content_hash`, `version`, `metadata`, `indexed_at` |
| `chunks` | `document_id` → `documents` (cascade delete), `chunk_index`, `content`, `token_count`, `embedding vector(768)`, `embedding_model` |

</details>

## Run the tests

From `backend/`, `npm test` runs the unit tests without a model or database. For a local database integration run, `npm run test:e2e` uses a separate database named `scifact_test`.

- [Indexing tests](backend/src/indexing/indexing.plan.spec.ts) cover when to skip or replace vectors.
- [RAG tests](backend/src/rag/rag.spec.ts) cover context, judgments and citations.
- [Metric tests](backend/src/evaluation/metrics.spec.ts) cover retrieval, classification and uncertainty.

## Evaluation

Retrieval and verdict quality answer different questions. Retrieval measures whether the right paper appeared in the results. Macro-F1 gives each verdict class equal weight. Accuracy counts the fraction of individual predictions that matched the labels.

| Retrieval split | Claims with evidence | Recall@5 | Recall@10 | MRR |
| --- | ---: | ---: | ---: | ---: |
| [Development](docs/eval/retrieval-dev.json) | 188 | 0.925 | 0.963 | 0.819 |
| [Training](docs/eval/retrieval-train.json) | 505 | 0.943 | 0.969 | 0.872 |

To compare both engines, prepare both options above and run these commands from `backend/`. Each verdict run uses 40 claims per class. Local timing depends on hardware and on whether the models are already loaded.

```sh
npm run eval:retrieval -- --split dev
npm run eval:rag -- --split dev --per-class 40 --engine llm --max-sources 3
npm run eval:rag -- --split dev --per-class 40 --engine nli --max-sources 3
```

See [the experiment report](docs/IMPROVEMENT-REPORT.md), [the recorded runs](docs/eval/runs/) and [the PowerShell evaluation script](scripts/evaluate-all.ps1) for the full comparison. The [original measurements](docs/measurements.md) include earlier prompt trials.

## Dataset and limitations

[SciFact](https://github.com/allenai/scifact) includes 5,183 abstracts and 1,109 labelled claims (809 training and 300 development). The verdict comparison above uses a balanced sample of 120 development claims. The dataset is English only and excludes full paper text. A missing finding may reflect a retrieval failure or the limits of the corpus.

This educational project is unsuitable for medical decisions. Inspect the cited abstracts before interpreting an answer. See the [dataset documentation and license](data/README.md#license-and-attribution). The command `npm run dataset:download` in `backend/` fetches a fresh copy if needed.

<details>
<summary>EPAM Tech Orda coursework and deliverables</summary>

Modules 3 and 4 cover the original RAG application and its evaluation with a second verdict engine.

## EPAM task checklist

| # | Requirement | Artifact | State |
|---|---|---|---|
| 1 | Project description in `.md` | this file | Done |
| 2 | Source data for the dataset | [data/](data/), [data/README.md](data/README.md) | Done |
| 3 | Local database with vector search | [docker-compose.yml](docker-compose.yml), [backend/drizzle/](backend/drizzle/) | Done |
| 4 | Embeddings client | [backend/src/embeddings/](backend/src/embeddings/) | Done |
| 5 | Script that fills the database | [backend/src/indexing/](backend/src/indexing/), [backend/src/cli/index-corpus.ts](backend/src/cli/index-corpus.ts) | Done (5,183 documents indexed) |
| 6 | LLM client | [backend/src/llm/](backend/src/llm/) | Done |
| 7 | UI | [frontend/](frontend/), served at `http://localhost:3000` | Done |
| 8 | RAG pipeline joined end to end | [backend/src/rag/](backend/src/rag/), [backend/src/retrieval/](backend/src/retrieval/) | Done: UI → query embedding → vector search → claim and abstracts in one prompt → answer in the UI |
| 9 | Demo video | [recording](https://drive.google.com/file/d/1WGNBQXO6gQuAigsr7gPprqSKWOFivYpv/view?usp=sharing), [script](docs/demo-video-script.md) | Done |

</details>
