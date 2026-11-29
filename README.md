# SciFact Claim Checker

A Retrieval-Augmented Generation (RAG) system that checks a scientific claim
against a corpus of research abstracts and answers **supported**,
**contradicted** or **not enough information**, citing the abstracts it used.

Everything runs locally and for free: PostgreSQL + pgvector in Docker, and both
the embedding model and the LLM in [Ollama](https://ollama.com).

> Practical task for EPAM Tech Orda, Module 3 "Retrieval-Augmented Generation".
>
> **Demo video:** _to be added when the system is complete._

## Status

The project is built in stages. This table is updated as each stage is verified.

| # | Stage | State |
|---|---|---|
| 0 | Local models run and answer through an OpenAI-compatible API | Done |
| 1 | Project skeleton: backend, database, migrations, health checks | Done |
| 2 | Dataset downloaded, described, split into corpus and evaluation data | Done |
| 3 | Embeddings client and idempotent indexing CLI | Planned |
| 4 | Vector search and retrieval evaluation (Recall@K, MRR) | Planned |
| 5 | LLM client and the RAG endpoint (verdict, citations, refusal) | Planned |
| 6 | Web UI and Swagger | Planned |
| 7 | Final documentation and demo video | Planned |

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
- **Chunk only when necessary.** The median abstract is ~357 tokens and only 2
  of 5,183 are estimated to exceed the embedding model's 2,048-token window, so
  one abstract is normally one chunk. Splitting a short abstract would only
  separate a finding from its context.
- **Task prefixes for the embedding model.** `nomic-embed-text` is trained with
  instruction prefixes: documents are embedded as `search_document: ...` and
  queries as `search_query: ...`. Omitting them degrades retrieval.
- **The embedding model is recorded per chunk.** Vectors from different models
  are not comparable; `chunks.embedding_model` lets the indexer detect a model
  change and re-embed instead of mixing vector spaces.
- **Exact search, no ANN index.** With ~5k vectors a sequential scan is exact
  (100% recall) and takes milliseconds. HNSW would add tuning and approximate
  results for no benefit at this size.
- **Context is packed by token budget.** The local LLM has a 4,096-token
  window. Five median abstracts fit, five long ones do not, so the prompt is
  filled chunk by chunk until the budget is reached rather than with a fixed K.
- **Provider-agnostic clients.** Embeddings and chat go through the
  OpenAI-compatible HTTP API. Ollama is the default; another provider (OpenAI,
  EPAM DIAL, OpenRouter) is a change of base URL, key and model name.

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
│   ├── src/health/        liveness and readiness routes
│   ├── drizzle/           SQL migrations
│   └── scripts/           dataset download
├── frontend/              web UI (stage 6)
├── data/
│   ├── corpus/            the knowledge base that gets indexed
│   └── eval/              labelled claims, used only for evaluation
├── docs/                  measured results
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
npm run start                 # http://localhost:3000
```

Check that it is up:

```bash
curl http://localhost:3000/health   # {"status":"ok"}
curl http://localhost:3000/ready    # database status and pgvector version
```

The dataset is already in the repository. To download it again from the
official source: `npm run dataset:download` (from `backend/`).

## Limitations

- **Small local LLM.** A 3B-parameter model is weaker than hosted models at
  judging support versus contradiction and at following a strict output format.
  Retrieval quality does not depend on it; verdict quality does.
- **4 GB of VRAM** limits the LLM to ~3–4B parameters and its context to 4,096
  tokens.
- **Cold start.** Ollama unloads a model after 5 idle minutes; the first
  request afterwards takes tens of seconds.
- **English, biomedical abstracts only.** The corpus is fixed; the system
  cannot verify claims outside it and is expected to say so.
- **Abstracts, not full papers.** Evidence that appears only in a paper's body
  is not available.
- **Not medical advice.** This is an educational project.

## EPAM task checklist

| # | Requirement | Artifact | State |
|---|---|---|---|
| 1 | Project description in `.md` | this file | In progress (video link pending) |
| 2 | Source data for the dataset | [data/](data/), [data/README.md](data/README.md) | Done |
| 3 | Local database with vector search | [docker-compose.yml](docker-compose.yml), [backend/drizzle/](backend/drizzle/) | Done |
| 4 | Embeddings client | — | Planned (model verified, see measurements) |
| 5 | Script that fills the database | — | Planned |
| 6 | LLM client | — | Planned (model verified, see measurements) |
| 7 | UI | [frontend/](frontend/) | Planned |
| 8 | RAG pipeline joined end to end | — | Planned |
| 9 | Demo video | — | Planned |

## Data license

SciFact is used under its original terms and is not relicensed here; see
[data/README.md](data/README.md#license-and-attribution).
