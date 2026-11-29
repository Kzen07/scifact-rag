# Measured results

Everything in this file was actually run; nothing is estimated unless it says
so. Each section records the date and the environment.

## Environment

| | |
|---|---|
| Machine | AMD Ryzen 7 5800H, 14 GB RAM, NVIDIA RTX 3050 Ti Laptop (4 GB VRAM), Windows 11 |
| Node.js | 24.11.1 |
| Docker engine | 29.6.2 |
| Ollama | 0.40.19 |
| PostgreSQL / pgvector | 17.12 / 0.8.7 (`pgvector/pgvector:pg17`) |

## Stage 0 — local models (2026-11-29)

Requests were sent to Ollama's OpenAI-compatible API at
`http://localhost:11434/v1`.

**Embeddings: `nomic-embed-text`**

| Check | Result |
|---|---|
| Vector size | 768 |
| Cosine similarity, query vs. a relevant sentence | 0.8911 |
| Cosine similarity, query vs. an unrelated sentence | 0.5000 |
| Batch of 32 short texts, model already loaded | ~250 ms (two consecutive runs: 254 ms, 253 ms) |
| Same batch right after the model was loaded | 2.6 s |
| First request ever (cold load) | 62 s |
| Placement | 100% GPU, context 2,048 tokens |

The query was `search_query: Does vitamin D supplementation reduce fracture
risk?`; the relevant text was a sentence about vitamin D and hip fractures, the
unrelated one a sentence about the transformer architecture, both prefixed with
`search_document: `.

Note that the unrelated pair still scores 0.50: cosine similarity from this
model is not centred at zero, so a refusal threshold has to be calibrated on
data rather than guessed.

**Chat: `llama3.2:3b`, temperature 0**

| Check | Result |
|---|---|
| Claim covered by the given context | Answered "supported" and cited `[1]` |
| Claim not covered by the given context | Answered exactly `NOT ENOUGH INFO.` |
| Warm response time (82 prompt tokens, 6 completion tokens) | 4.7 s |
| First request ever (cold load) | 85 s |
| Placement | 80% GPU / 20% CPU, context 4,096 tokens |
| GPU memory with both models loaded | 2,760 MiB of 4,096 MiB |

These are two hand-written examples that prove the models work end to end.
They are not an evaluation; the evaluation on SciFact's labelled claims comes
at stages 4 and 5.

## Stage 1 — skeleton and database (2026-11-29)

| Check | Result |
|---|---|
| `npm run typecheck` | Passed |
| `npm run lint` | Passed, no warnings |
| `npm run build` | Passed |
| `npm run test:e2e` | 1 test passed |
| `docker compose up -d` | Container `scifact-postgres` healthy |
| `npm run db:migrate` | 2 migrations applied; tables `documents` and `chunks` created |
| `npm run db:migrate` run a second time | No changes, no errors |
| Column type | `chunks.embedding` is `vector(768)` |
| `GET /health` | `200 {"status":"ok"}` |
| `GET /ready` | `200`, `database: up`, `pgvector: 0.8.7` |
| `GET /ready` with the database container stopped | `503`, `database: down`, message `PostgreSQL is not reachable` |
| `GET /ready` after the container was started again | `200` (the connection pool recovered without restarting the app) |

## Stage 2 — dataset (2026-11-29)

`npm run dataset:download` downloaded the official archive (3,115,079 bytes,
SHA-256 `11c621288d41ac144d29b13b0f8503b3820b7d6e8b1f6ff24dff335c196d76be`)
and produced:

| File | Size | Records |
|---|---|---|
| `data/corpus/corpus.jsonl` | 8,307,875 bytes | 5,183 abstracts |
| `data/eval/claims_train.jsonl` | 175,616 bytes | 809 claims |
| `data/eval/claims_dev.jsonl` | 65,007 bytes | 300 claims |

Integrity checks made by the script: all 5,183 `doc_id` values are unique, no
abstract is empty, and every evidence document referenced by a claim exists in
the corpus (0 missing in both splits).

The full statistics are in [data/dataset-stats.json](../data/dataset-stats.json)
and explained in [data/README.md](../data/README.md).
