# SciFact Claim Checker

A Retrieval-Augmented Generation (RAG) system that checks a scientific claim
against a corpus of research abstracts and answers **supported**,
**contradicted** or **not enough information**, citing the abstracts it used.

Everything runs locally and for free: PostgreSQL + pgvector in Docker, and both
the embedding model and the LLM in [Ollama](https://ollama.com).

> Practical task for EPAM Tech Orda, Module 3 "Retrieval-Augmented Generation".
>
> **Demo video (3.5 minutes):** <https://drive.google.com/file/d/1WGNBQXO6gQuAigsr7gPprqSKWOFivYpv/view?usp=sharing>

> **Module 4 "Advanced RAG": the verdict engine was improved.** Target metric:
> verdict macro-F1 on SciFact dev, **0.401 → 0.579 (+44%)**, paired 95%
> interval of the gain [+0.055, +0.291]; median latency 6.6 s → 3.1 s.
> The LLM judge was replaced by a sentence-level NLI verifier. Full kick-off,
> measurements, iterations and conclusions:
> **[docs/IMPROVEMENT-REPORT.md](docs/IMPROVEMENT-REPORT.md)**.

![The web page showing a verdict, the cited abstract, its original id and similarity](docs/ui.jpg)

## Status

The project is built in stages. This table is updated as each stage is verified.

| # | Stage | State |
|---|---|---|
| 0 | Local models run and answer through an OpenAI-compatible API | Done |
| 1 | Project skeleton: backend, database, migrations, health checks | Done |
| 2 | Dataset downloaded, described, split into corpus and evaluation data | Done |
| 3 | Embeddings client and idempotent indexing CLI | Done |
| 4 | Vector search and retrieval evaluation (Recall@K, MRR) | Done |
| 5 | LLM client and the RAG endpoint (verdict, citations, refusal) | Done |
| 6 | Web UI | Done |
| 7 | Final documentation and demo video | Done |
| 8 | Module 4: metrics, automated evaluation, NLI verifier (+44% verdict macro-F1) | Done |

Measured results of every completed stage are in
[docs/measurements.md](docs/measurements.md).

## Main idea

A general-purpose LLM does not remember what individual research papers say,
and when asked it tends to answer anyway. This tool grounds the answer in a
fixed corpus instead:

1. the user enters a claim, e.g. _"Vitamin D supplementation reduces the risk of
   hip fracture in the elderly"_;
2. the system finds the abstracts most relevant to the claim;
3. the LLM reads **only those abstracts** and returns a verdict with citations;
4. if nothing relevant is found, the system says so instead of guessing.

## How it works

**Indexing** (offline, run from the command line):

```mermaid
flowchart LR
    A[data/corpus/corpus.jsonl] --> B[Load and normalize]
    B --> C{content hash changed?}
    C -- no --> S[skip]
    C -- yes --> D[Chunk only if too long]
    D --> E["Embed with prefix<br/>search_document:"]
    E --> F[(PostgreSQL + pgvector)]
```

**Answering a claim** (online):

```mermaid
flowchart LR
    U[Claim from the UI] --> Q["Embed with prefix<br/>search_query:"]
    Q --> R[Cosine search in pgvector]
    R --> T{similar enough?}
    T -- no --> N[Not enough information]
    T -- yes --> P[Pack chunks into the token budget]
    P --> L[LLM: verdict + citations]
    L --> O[Answer with sources]
```

## Design decisions

- **The pipeline is written by hand, without LangChain.** The goal is to
  understand each step: chunking, embedding, search, prompt assembly.
- **Stable document ids and content hashing.** A document's id is built from its
  source and original id (`scifact:4983`). The indexer stores a SHA-256 of the
  content; on a re-run an unchanged document is skipped, a changed one has its
  chunks replaced in one transaction and its `version` incremented. Running the
  indexer twice must not create duplicates or spend embedding calls.
- **Original ids are preserved.** `documents.external_id` keeps SciFact's
  `doc_id`, so search results can be compared with the dataset's labels.
- **Evaluation labels are never indexed.** The corpus and the labelled claims
  live in separate folders; the indexer reads only `data/corpus/`.
- **Chunk only when necessary.** One abstract is normally one chunk: splitting
  a short abstract would only separate a finding from its context. Measured
  with the real tokenizer, every abstract fits the embedding model's
  2,048-token window (the longest is 1,943 tokens). The chunker works from a
  deliberately pessimistic estimate, so 3 of 5,183 abstracts are split in two;
  the other 5,180 are stored whole.
- **The chunker, not the model, enforces the size limit.** Ollama does not
  reject an over-long input: it silently truncates it to 2,048 tokens and
  answers `200`. Text beyond the limit would simply never be searchable, so the
  limit has to be guaranteed before the request is made.
- **Task prefixes for the embedding model.** `nomic-embed-text` is trained with
  instruction prefixes: documents are embedded as `search_document: ...` and
  queries as `search_query: ...`. Omitting them degrades retrieval.
- **The embedding model is recorded per chunk.** Vectors from different models
  are not comparable; `chunks.embedding_model` lets the indexer detect a model
  change and re-embed instead of mixing vector spaces.
- **Embed first, then write in one transaction.** For each batch the slow and
  fallible step (the model call) happens before anything is written; the
  documents, the removal of their old chunks and the new chunks are then
  committed together. A stored content hash therefore always means "the chunks
  for exactly this content are present", and a run that dies midway can simply
  be started again.
- **Retries only where they can help.** Network errors, timeouts, `429` and
  `5xx` are retried with exponential backoff and jitter; an unknown model or a
  wrong vector size fails immediately with an explanatory message.
- **Deleting is opt-in.** Documents that disappeared from the source file are
  reported; they are removed only with `--prune`, so a truncated file cannot
  silently wipe the index.
- **Exact search, no ANN index.** With ~5k vectors a sequential scan is exact
  (100% recall) and takes tens of milliseconds. HNSW would add tuning and
  approximate results for no benefit at this size.
- **Context is packed by token budget.** The local LLM has a 4,096-token
  window. Five median abstracts fit, five long ones do not, so the prompt is
  filled chunk by chunk until the budget is reached rather than with a fixed K.
- **Provider-agnostic clients.** Embeddings and chat go through the
  OpenAI-compatible HTTP API. Ollama is the default; another provider (OpenAI,
  EPAM DIAL, OpenRouter) is a change of base URL, key and model name.

## Indexing pipeline

```bash
cd backend
npm run corpus:index                 # index data/corpus/corpus.jsonl
npm run corpus:index -- --dry-run    # only report what would be done
npm run corpus:index -- --help       # --file, --limit, --force, --prune
```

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
    loop each batch of 32 pending documents
        S->>S: chunk (split only if over the limit)
        S->>E: embedDocuments(texts)
        E->>O: POST /v1/embeddings with "search_document: " prefix
        O-->>E: vectors (validated: count and size 768)
        S->>DB: one transaction: upsert documents, delete old chunks, insert new
    end
    S-->>CLI: report
```

What decides whether a document is embedded again:

| Situation | Action | `version` |
|---|---|---|
| Not in the database | `new` | 1 |
| Content hash differs | `changed` | +1 |
| Same content, but vectors missing or made by another model | `reembed` | unchanged |
| Same content, same model | `unchanged`: no model call at all | unchanged |

Known limitation: a change of the chunking rules or of the task prefix is not
detected automatically, because neither is part of the content hash. After
such a change run the indexer with `--force`.

## Checking a claim

```bash
curl -X POST http://localhost:3000/api/check \
  -H "content-type: application/json" \
  -d '{"claim": "ALDH1 expression is associated with better breast cancer outcomes."}'
```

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

This is a real response, shortened. The 20 seconds include loading the model
after an idle period; a warm request takes about 5 seconds.

What happens between the request and the answer:

1. **Retrieve.** The claim is embedded and the 10 nearest chunks are fetched.
2. **Filter.** Chunks below the similarity threshold (0.70, calibrated on the
   train claims) are dropped. If none is left the answer is
   `NOT_ENOUGH_INFO` and the LLM is not called at all.
3. **Pack.** The remaining chunks are added best first while they fit the token
   budget: the model's context window minus the room reserved for the answer,
   the instructions and the claim. At most 3 abstracts are used.
4. **Judge.** The LLM sees the claim and the numbered abstracts in one prompt
   and judges **each abstract separately**: `SUPPORTS`, `CONTRADICTS` or
   `NOT_ENOUGH_INFO`, naming the finding first. The answer is constrained to a
   JSON schema, so it cannot be malformed.
5. **Decide.** The verdict is derived in code from those judgments, and the
   abstracts behind it become the citations.

Decisions behind this:

- **Similarity and agreement are reported separately.** `similarity` says how
  close an abstract is to the claim; `relation` says what it concludes. An
  abstract that refutes a claim is as similar to it as one that confirms it,
  and the evaluation shows that claims with no evidence at all still find
  abstracts at 0.77 similarity. The threshold only keeps unrelated questions
  out; whether a claim is supported is decided by reading.
- **Citations cannot be invented.** The model refers to abstracts only by
  their number in the prompt. The mapping back to the paper's original id is
  done in code; a number that was not in the prompt is ignored, and an abstract
  the model skipped counts as `NOT_ENOUGH_INFO`.
- **One judgment per abstract instead of one overall verdict.** It is a
  simpler question for a small model, and it makes every answer inspectable:
  the response shows what the model concluded about each source.
- **Few abstracts per prompt.** Each additional abstract is another chance for
  a small model to see support that is not there. On train claims, going from
  5 to 3 abstracts together with a stricter prompt raised correct verdicts from
  30% to 53% of the sample (see docs/measurements.md).
- **The explanation is assembled in code.** The model also writes a sentence
  of its own, but in testing it contradicted the model's own labels ("no
  evidence either way" next to a `CONTRADICTS` judgment). The sentence shown
  to the user is built from the judgments, so it always matches the verdict
  and the citations.
- **A failing model is a 503, not a 500.** A model that is down or returns an
  unusable answer is reported as "service unavailable" with the reason.

The same check is available in the browser at <http://localhost:3000>: the
page in [frontend/](frontend/) shows the verdict, every abstract that was
shown to the model with its original id and similarity, which of them are the
evidence, and how the answer was produced.

## Evaluation

| What | Split | Result |
|---|---|---|
| Retrieval, Recall@5 / Recall@10 / MRR | dev, 188 claims with evidence | 0.925 / 0.963 / 0.819 |
| Retrieval, Recall@5 / Recall@10 / MRR | train, 505 claims with evidence | 0.943 / 0.969 / 0.872 |
| Verdicts, macro-F1, LLM judge (Module 3) | dev, 120 claims (40 per verdict) | 0.401 (95% CI 0.309–0.487) |
| Verdicts, macro-F1, NLI verifier (Module 4) | same 120 claims | **0.579** (0.486–0.665) |

**Retrieval** was evaluated on every claim of both splits, with the threshold
chosen on train and the dev numbers used for no decision.

**Verdicts** were evaluated in Module 4 on a stratified dev sample, with the
NLI thresholds tuned on train only; method, confusion matrices, conditions
(1/3/5 abstracts) and significance tests are in
[docs/IMPROVEMENT-REPORT.md](docs/IMPROVEMENT-REPORT.md). The Module 3
prompt-development numbers (7 of 23, 10 of 19 train claims) are kept in
[docs/measurements.md](docs/measurements.md) as history.

```bash
npm run eval:retrieval -- --split dev                 # about 40 seconds
npm run eval:rag -- --split dev --per-class 20        # about 6 minutes of GPU time, resumable
```

Details and raw output: [docs/measurements.md](docs/measurements.md),
[docs/eval/](docs/eval/).

## Dataset

[SciFact](https://github.com/allenai/scifact): 5,183 abstracts of biomedical
papers, plus 1,109 expert-labelled claims (809 train, 300 dev) that say which
abstracts support or contradict each claim. 112 of the 300 dev claims have no
evidence in the corpus, which gives ground truth for the "not enough
information" answer as well.

Full description, record formats, statistics and license:
[data/README.md](data/README.md).

## Technical details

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

Database schema ([backend/src/database/schema.ts](backend/src/database/schema.ts)):

| Table | Key columns |
|---|---|
| `documents` | `id` (stable), `source`, `external_id` (original id), `title`, `content`, `content_hash`, `version`, `metadata`, `indexed_at` |
| `chunks` | `document_id` → `documents` (cascade delete), `chunk_index`, `content`, `token_count`, `embedding vector(768)`, `embedding_model` |

## Project structure

```
.
├── backend/               NestJS API, database schema, migrations, scripts
│   ├── src/config/        environment validation
│   ├── src/database/      Drizzle schema and database module
│   ├── src/embeddings/    client for the embedding model
│   ├── src/indexing/      source reader, chunker, planner, repository, service
│   ├── src/retrieval/     vector search
│   ├── src/llm/           client for the chat model
│   ├── src/rag/           context selection, prompt, verdict, HTTP endpoint
│   ├── src/evaluation/    reading the labelled claims, metrics
│   ├── src/providers/     shared HTTP helper for OpenAI-compatible APIs
│   ├── src/cli/           command-line entry points: indexer and evaluations
│   ├── src/health/        liveness and readiness routes
│   ├── test/              tests that need the real database
│   ├── drizzle/           SQL migrations
│   └── scripts/           dataset download
├── frontend/              the web page, served by the backend (no build step)
├── data/
│   ├── corpus/            the knowledge base that gets indexed
│   └── eval/              labelled claims, used only for evaluation
├── docs/                  measured results, raw evaluation output in docs/eval/
├── docker-compose.yml     PostgreSQL + pgvector
└── .env.example
```

## Requirements

- Node.js 20.12 or newer (developed on 24)
- Docker with Docker Compose
- [Ollama](https://ollama.com) with two models pulled:
  `ollama pull nomic-embed-text` and `ollama pull llama3.2:3b`
- About 3 GB of disk space for the models; a GPU with 4 GB of VRAM is enough

## Getting started

```bash
cp .env.example .env          # local defaults, no secrets required
docker compose up -d          # PostgreSQL + pgvector on port 5433

cd backend
npm install
npm run db:migrate            # enables pgvector, creates the tables
npm run corpus:index          # embeds and stores the corpus (about 2 minutes)
npm run start                 # http://localhost:3000
```

The verdict engine is `nli` by default (Module 4). It needs the verifier
running next to the backend, see [verifier/README.md](verifier/README.md):

```bash
cd verifier && python -m venv .venv
.venv/Scripts/python -m pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m pip install -r requirements.txt
cd ../backend && npm run verifier     # http://localhost:8001, keep it running
```

Set `VERDICT_ENGINE=llm` in `.env` to use the Module 3 LLM judge instead.

Evaluation (Module 4): `pwsh scripts/evaluate-all.ps1` runs every measurement
of the report; see [docs/IMPROVEMENT-REPORT.md](docs/IMPROVEMENT-REPORT.md#2-automated-measurement).

Open <http://localhost:3000> and enter a claim, or click one of the examples.

Check that it is up:

```bash
curl http://localhost:3000/health   # {"status":"ok"}
curl http://localhost:3000/ready    # database status and pgvector version
```

The dataset is already in the repository. To download it again from the
official source: `npm run dataset:download` (from `backend/`).

Tests (from `backend/`):

```bash
npm test             # unit tests: no database or model needed
npm run test:e2e     # needs the database container; uses its own database, scifact_test
```

## Limitations

- **Verdicts are right about 58% of the time** (NLI engine, macro-F1 0.579 on
  dev; the Module 3 LLM judge: 0.401, measured in Module 4). The NLI verifier
  is cautious: it often answers "not enough information" for a supported
  claim whose evidence is spread over several sentences. Treat a verdict as a
  pointer to the cited sentence and abstract, not as a conclusion.
- **The model's own explanations cannot be trusted** either, which is why the
  explanation shown to the user is built from its per-abstract labels.
- **The threshold blocks a few answerable claims.** At 0.70 about 2% of the
  evidence abstracts on dev fall below it.
- **4 GB of VRAM** limits the LLM to ~3–4B parameters and its context to 4,096
  tokens.
- **Cold start.** Ollama unloads a model after 5 idle minutes; the first
  request afterwards takes tens of seconds.
- **Hardware.** The development laptop restarted twice under sustained GPU
  load. The cause was not established; the verdict evaluation was not run
  because of it.
- **English, biomedical abstracts only.** The corpus is fixed; the system
  cannot verify claims outside it and is expected to say so.
- **Abstracts, not full papers.** Evidence that appears only in a paper's body
  is not available.
- **Not medical advice.** This is an educational project.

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

## Data license

SciFact is used under its original terms and is not relicensed here; see
[data/README.md](data/README.md#license-and-attribution).
