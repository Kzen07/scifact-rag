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

## Stage 3 — embeddings client and indexing pipeline (2026-11-29)

### Calibration against the real model

Done before writing the chunker, to replace the "characters / 4" guess.

| Measurement | Result |
|---|---|
| Characters per token, 96 abstracts spread evenly over the corpus | min 3.43 · p05 3.77 · median 4.43 · max 5.94 |
| The two longest abstracts (10,127 and 10,088 characters) | 1,923 and 1,943 tokens: both fit the 2,048-token window |
| An artificial 17,749-character input | `200 OK`, `prompt_tokens = 2048`: **silently truncated**, no error |
| An unknown model name | `404`, `model 'no-such-model' not found` |
| One request with 16 / 32 / 64 abstracts | 333 ms / 585 ms / 1,153 ms: linear, so a larger batch gains nothing |

Consequences: the chunker must enforce the limit itself, since the model will
not complain; the token estimate uses 3.4 characters per token, the pessimistic
end of the measured range; the batch size stays at 32.

### Automated tests

| Suite | Result |
|---|---|
| `npm test` (unit, no database or model) | 24 tests in 3 files passed |
| `npm run test:e2e` (real PostgreSQL + pgvector, fake embedding model) | 12 tests in 2 files passed |
| `npm run typecheck`, `npm run lint` | Passed, no warnings |

The integration suite runs the real pipeline and SQL against a separate
database (`scifact_test`) and replaces only the model with a deterministic
fake, which also records every call. It covers: first run, repeated run (zero
model calls, identical rows), added document, changed document, changed
embedding model, model failure in the middle of a run, removed document with
and without `--prune`, a long document split into chunks, and dry run.

### Scenarios with the real model

The actual CLI, real Ollama and real PostgreSQL, on the first 200 documents of
the corpus in a separate database so the main index stays untouched.

| # | Scenario | Plan | Embedded | Result |
|---|---|---|---|---|
| 1 | First run | 200 new | 200 | 8.8 s, 200 documents and 200 chunks |
| 2 | Repeated run | 200 unchanged | 0 | 43 ms, nothing written |
| 3 | One document added | 1 new, 200 unchanged | 1 | 99 ms, 201 documents |
| 4 | One document edited | 1 changed, 200 unchanged | 1 | `version` 1 → 2, new hash, old chunk replaced (still 1 chunk for that document) |
| 5a | One document removed from the file | 200 unchanged, 1 orphaned | 0 | Reported, nothing deleted |
| 5b | Same file with `--prune` | 1 deleted | 0 | 200 documents, 200 chunks |
| 6 | Model unreachable, one document pending | — | 0 | 3 attempts with backoff (261 ms, 405 ms), exit code 1, the pending document still at `version` 1 with its old hash |
| 7 | Same file once the model is back | 1 changed, 199 unchanged | 1 | `version` 1 → 2 |
| 8 | Model unreachable, nothing to index | 200 unchanged | 0 | Exit code 0: an up-to-date index needs no model |
| 9 | Unknown model name | — | 0 | Exit code 1 after a single attempt (`404` is not retried), nothing written |
| 10 | `--force --dry-run` | 200 reembed | 0 | Plan reported, nothing written |

"Model unreachable" was produced by pointing `EMBEDDING_BASE_URL` at a closed
port, which gives the same connection error as a stopped Ollama without
stopping the one in use.

The message printed in scenario 6:

```
Indexing failed: Embedding provider is not reachable at http://localhost:11499/v1 (connection failed). Is Ollama running?
Batches written before the failure are saved. Run the command again to continue from there.
```

### Full corpus

| Run | Plan | Embedded | Time |
|---|---|---|---|
| First run | 5,183 new | 5,186 chunks | 119.3 s (about 23 ms per document, model call and database write together) |
| Repeated run | 5,183 unchanged | 0 | 167 ms inside the pipeline, 1.6 s including process start |

State of the main database after indexing:

| Check | Value |
|---|---|
| Documents / distinct original ids | 5,183 / 5,183 |
| Chunks | 5,186 |
| Documents without chunks | 0 |
| Documents with more than one chunk | 3 |
| Vector size | 768 for every chunk |
| Embedding models present | `nomic-embed-text` only |
| Estimated tokens per chunk | median 420, max 2,030 (limit 2,048) |
| Size on disk | `chunks` 29 MB, `documents` 9 MB |

**Chunking of the three long abstracts.** The first version of the chunker
filled a chunk completely and left the rest, which produced a tiny last chunk
for a document just over the limit. It was changed to aim for parts of equal
size, and the three documents were indexed again:

| Document | Before (estimated tokens) | After |
|---|---|---|
| 10749308 | 1,996 + 1,020 | 1,546 + 1,470 |
| 26067999 | 2,013 + 981 | 1,533 + 1,461 |
| 15521377 | 1,974 + 92 | 1,062 + 1,004 |

### An unplanned crash test

While a `--force` re-index of the whole corpus was running, the machine
restarted without a clean shutdown (Windows logged Kernel-Power event 41; the
cause is unknown). What was found afterwards:

- The run had committed 3 batches (96 documents) before the restart.
- The database was consistent: 5,183 documents, 5,186 chunks, no document
  without chunks, and a dry run reported 5,183 unchanged.
- One compiled file in `dist/` was corrupted and the project had to be rebuilt.
  Source files and the Git repository were intact.

This is the behaviour the per-batch transaction is meant to give, observed in
a real failure rather than a simulated one.

### Are the stored vectors searchable?

A sanity check, **not an evaluation**: for the first 10 dev claims that have
evidence, the claim was embedded with the `search_query: ` prefix and the 10
nearest chunks were fetched with pgvector's cosine distance operator.

| Rank of the labelled evidence abstract | Claims |
|---|---|
| 1 | 8 |
| 2 | 1 |
| 5 | 1 |
| Not in the top 10 | 0 |

One exact-search query over all 5,186 vectors, including the join to
`documents`, took 35–90 ms. The proper retrieval evaluation on all 300 dev
claims (Recall@K, MRR) is stage 4.

## Stage 4 — retrieval evaluation (2026-11-29)

`npm run eval:retrieval -- --split <train|dev>`. Every claim is embedded with
the query prefix, the 20 nearest chunks are fetched, and the documents are
compared with the abstracts SciFact marks as evidence. Only claims that have
evidence count towards the retrieval metrics. Raw output:
[eval/retrieval-train.json](eval/retrieval-train.json),
[eval/retrieval-dev.json](eval/retrieval-dev.json).

| Metric | train (505 claims with evidence) | dev (188 claims with evidence) |
|---|---|---|
| Recall@1 | 0.778 | 0.710 |
| Recall@3 | 0.909 | 0.860 |
| Recall@5 | 0.943 | 0.925 |
| Recall@10 | 0.969 | 0.963 |
| Recall@20 | 0.980 | 0.977 |
| MRR | 0.872 | 0.819 |
| Run time | 110 s for 809 claims | 40 s for 300 claims |

The train split was used to choose the threshold below; **dev is the
independent result** and was not used for any decision.

### Similarity is not agreement

| Top-1 cosine similarity | train median | dev median |
|---|---|---|
| Claims that have evidence in the corpus | 0.827 | 0.827 |
| Claims that have **no** evidence in the corpus | 0.779 | 0.774 |

A claim with no evidence is still about a topic the corpus covers, so its
nearest abstract is almost as close as for a claim that can be proven. A
similarity threshold therefore cannot tell "supported" from "not enough
information"; only reading the abstract can. The threshold has a narrower job:
keeping clearly unrelated questions away from the LLM.

### Calibrating the threshold on train

Eight hand-written off-topic queries (football, cooking, programming, history)
scored between 0.549 and 0.669 against their nearest abstract.

| Threshold | Evidence abstracts kept (train) | Off-topic queries blocked | No-evidence claims blocked (train) |
|---|---|---|---|
| 0.60 | 97.7% | 3 of 8 | 0% |
| 0.65 | 97.7% | 6 of 8 | 0% |
| **0.70** | **97.2%** | **8 of 8** | **4.9%** |
| 0.75 | 92.9% | 8 of 8 | 25.0% |

97.7% is the ceiling here: the remaining evidence abstracts were not among the
20 nearest at all. **0.70 was chosen**: it blocks every off-topic query at a
cost of 0.5 points of evidence.

On dev the same threshold keeps 94.7% of the evidence abstracts against a
ceiling of 96.7%, a loss of 1.9 points, larger than on train. One visible
case: the dev claim "1/2000 in UK have abnormal PrP positivity" finds its
evidence abstract at rank 1 with similarity 0.6996 and is blocked. The
threshold was not adjusted after seeing this; 0.65 would be the choice for
someone who prefers an extra LLM call over a missed answer
(`RETRIEVAL_MIN_SIMILARITY`).

## Stage 5 — LLM client and RAG pipeline (2026-11-29)

### The local LLM, measured

| Measurement (`llama3.2:3b`) | Result |
|---|---|
| Schema-constrained JSON (`response_format: json_schema`) | Supported by Ollama's OpenAI-compatible API |
| Characters per token, 24 abstracts | min 4.03 · median 4.65 · max 5.74 |
| Chat template overhead | 25 tokens |
| 2,123 prompt tokens + 165 answer tokens, warm | 6.3 s |
| Available RAM with the model loaded | about 0.8 GB of 13.9 GB |

The LLM tokenizer is more economical than the 3.4 characters per token used
for the stored `token_count`, so those estimates are an upper bound for the
LLM as well and the context can be packed with them directly.

### End-to-end through HTTP

`POST /api/check` on the running application, real models:

| Request | Result |
|---|---|
| "ALDH1 expression is associated with better breast cancer outcomes." | `CONTRADICT`, citing document 45638119 ("ALDH1 is associated with poor clinical outcome"), which is the abstract SciFact labels as contradicting this claim. 3 abstracts in the prompt, 7 candidates below the threshold, 1,160 prompt tokens |
| "Who won the 2018 FIFA World Cup?" | `NOT_ENOUGH_INFO` in 69 ms, LLM not called (top similarity 0.549) |
| "1/2000 in UK have abnormal PrP positivity." | `NOT_ENOUGH_INFO`, LLM not called: the threshold case described above |
| `{"claim": "short"}` | `400`, "claim: Too small: expected string to have >=10 characters" |

### Prompt development on train claims

The prompt was developed on a stratified sample of 24 train claims (8 per
expected verdict); dev claims were not used.

**Version 1** — five abstracts per prompt, short instructions
([eval/prompt-trials/v1-summary.json](eval/prompt-trials/v1-summary.json)):

| | Result |
|---|---|
| Evidence abstract present in the prompt | 15 of 15 claims that have one |
| Correct verdicts | 7 of 23 (one answer was not valid JSON) |
| Predicted `SUPPORT` | 22 of 23 |
| Median time per claim | 9.9 s |

Retrieval was not the problem. The model labelled almost any abstract on the
same topic as supporting, often 3 to 5 of the 5 shown, and one false "supports"
is enough to turn the verdict.

**Version 2** — an explicit step-by-step procedure, the statement that most
abstracts are not evidence, a worked example with a contradiction, three
abstracts per prompt instead of five, and a JSON schema that allows exactly
one judgment per abstract. The run was cut short by a machine restart after
19 of 24 claims; each result is written as soon as it is ready, so those 19
survived
([eval/prompt-trials/v2-rows-interrupted.jsonl](eval/prompt-trials/v2-rows-interrupted.jsonl)):

| Expected verdict | Claims | Correct | What the errors were |
|---|---|---|---|
| `SUPPORT` | 8 | 7 | 1 × not enough info |
| `CONTRADICT` | 8 | 1 | 5 × support, 2 × not enough info |
| `NOT_ENOUGH_INFO` | 3 | 2 | 1 × support |
| Total | 19 | 10 (53%) | |

Median time per claim fell to about 5.5 s. The model no longer supports
everything, but it still reads a contradicting abstract as support: it does
not reliably compare the direction of a finding with the direction of the
claim. That is a limit of a 3B-parameter model more than of the prompt.

**These are 19 train claims, not an evaluation.** The independent evaluation
of verdicts on dev claims was not run: after the second restart described
below, long model runs were stopped. The accuracy of the verdicts is therefore
unknown, and nothing in this file should be read as a measurement of it.

### Machine stability

The computer restarted without a clean shutdown twice on this day (Windows
Kernel-Power event 41, no bug check recorded), both times during sustained GPU
work: once while re-embedding the corpus and once during the second prompt
trial. Shortly before the second restart the GPU was at 81 °C and available
RAM was about 0.6 GB. The cause is not established. No project data was lost
either time; long GPU runs were stopped after the second restart.

## Stage 6 — web UI (2026-11-29)

The page in `frontend/` was opened at `http://localhost:3000` and used with
the real models, three requests in total:

| Claim entered | What the page showed |
|---|---|
| "Who won the 2018 FIFA World Cup?" | "Not enough information"; "No abstract reached the similarity threshold of 0.7; the closest one scored 0.549"; the model was not called |
| "ALDH1 expression is associated with better breast cancer outcomes." | "Contradicted"; document 45638119 at similarity 0.867 marked "Contradicts the claim" and "Evidence for the verdict"; two more abstracts (0.716, 0.704) marked "Related, but not evidence" |
| "ALDH1 expression is associated with poorer prognosis in breast cancer." | "Supported"; document 45638119 at similarity 0.872 marked as evidence; 1,293 prompt tokens, 140 answer tokens, 4.5 s in total |

SciFact labels document 45638119 as contradicting the first of the two ALDH1
claims and supporting the second, so both verdicts and both citations are
correct. Two hand-picked examples are a demonstration, not a measurement.

A defect found here and fixed: for the "better outcomes" claim the model's own
explanation read "the abstracts do not provide evidence for or against the
claim" while it had labelled the first abstract `CONTRADICTS`. The explanation
shown to the user is now assembled in code from the labels.

| Check | Result |
|---|---|
| `npm test` | 46 tests in 6 files passed |
| `npm run test:e2e` | 18 tests in 2 files passed, including "GET / serves the web page" and request validation |
| Browser console during the three requests | No errors |

## Stage 7 — repository readiness (2026-11-29)

The repository was cloned into an empty folder and the steps from the README
were followed there, to check that nothing depends on files that exist only on
the development machine.

| Step in the fresh clone | Result |
|---|---|
| `git clone` | 83 tracked files, 8.7 MB |
| `cp .env.example .env` | The defaults work without changes |
| `npm ci` | Completed |
| `npm run build` | Passed |
| `npm test` | 46 tests passed |
| `npm run test:e2e` | 18 tests passed |
| `npm run db:migrate` | No changes, no errors |
| `npm run corpus:index -- --dry-run` | 5,183 unchanged, 0 new: the committed corpus is exactly what is in the index |

Not repeated in the clone, because they need the GPU: the full indexing run and
requests that call the language model. Both were verified earlier on the
working copy (stages 3 and 6).

Checked before each commit: no `.env`, build output, dependencies or downloaded
archives are tracked, and no file contains a key or token. The only credential
in the repository is the default password of the local development database
in `.env.example`.
