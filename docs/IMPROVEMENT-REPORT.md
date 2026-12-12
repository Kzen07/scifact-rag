# Module 4 — Improving the RAG system: metrics, measurement, enhancement

Practical task for EPAM Tech Orda, Module 4 "Advanced RAG". The system under
improvement is the SciFact Claim Checker built in Module 3 (this repository):
a claim goes in, the system retrieves research abstracts and answers
**SUPPORT**, **CONTRADICT** or **NOT ENOUGH INFO**, citing the abstracts.

Everything below was actually run on the machine described in
[measurements.md](measurements.md#environment); raw outputs are in
[`docs/eval/runs/`](eval/runs/).

- [1. Kick-off: which metrics matter](#1-kick-off-which-metrics-matter)
- [2. Automated measurement](#2-automated-measurement)
- [3. Baseline: the current system](#3-baseline-the-current-system)
- [4. Enhancement: an NLI verifier](#4-enhancement-an-nli-verifier)
- [5. Results after the enhancement](#5-results-after-the-enhancement)
- [6. Iterations and conclusions](#6-iterations-and-conclusions)

---

## 1. Kick-off: which metrics matter

### Who uses the system and what they need

The user is a researcher, a science journalist or a fact-checker who has a
claim ("ALDH1 expression is associated with poorer prognosis in breast
cancer") and wants to know whether the literature backs it. Value for them,
in order:

1. **The verdict is right.** A wrong "supported" is the worst outcome: it gives
   false confidence and gets repeated. A missed "contradicted" is nearly as bad,
   because finding counter-evidence is the main reason to use a fact-checker
   instead of a search engine.
2. **The verdict points at the right paper**, so the user can check it.
3. **It answers fast enough to use interactively** (seconds, not minutes).
4. Unrelated questions are refused instead of answered from the model's memory.

### Candidate metrics

| Layer | Metric | What it shows | Current value (Module 3) |
|---|---|---|---|
| Retrieval | Recall@1 / @5 / @10, MRR | Is the evidence abstract among the first K found | dev: 0.710 / 0.925 / 0.963, MRR 0.819 |
| Retrieval → prompt | Evidence in prompt | Is the evidence abstract in what the judge reads | dev: 94.7% of evidence kept by the threshold |
| Generation | **Verdict macro-F1** | Are SUPPORT / CONTRADICT / NEI right, each class weighted equally | unknown; 19 train claims gave 53% accuracy, CONTRADICT 1 of 8 |
| Generation | Per-verdict recall | Which kind of mistake | CONTRADICT recall ≈ 0.13 on those 19 |
| Generation | Citation precision | Share of cited papers that are real evidence | not measured |
| Operations | Latency per claim (median, p95) | Interactive or not | ≈ 5–10 s with `llama3.2:3b` on a laptop GPU |
| Operations | Off-topic refusal | Unrelated questions never reach the model | 8 of 8 (threshold 0.70) |

### The choice: verdict macro-F1 (primary), latency (secondary)

**Retrieval is not where the value is lost.** Recall@10 is 0.963 and the
evidence abstract reaches the prompt for ~95% of claims: even a perfect
retriever could add at most a few points, and Recall@5 = 0.925 cannot grow by
30% at all. Module 3 found the real failure one step later: the 3B-parameter
LLM reads the right abstract and still gets the verdict wrong, mostly by
calling a *contradicting* abstract *supporting*.

**Macro-F1 over the three verdicts** is the target metric because:

- it is what the user consumes — the verdict — measured against SciFact's
  expert labels;
- it weighs the three classes equally, so a system that nearly never says
  CONTRADICT cannot hide behind good SUPPORT numbers (plain accuracy can);
- it is the standard label metric of SciFact (Wadden et al., 2020), so the
  numbers are comparable with the literature.

**Latency** is the secondary metric: an improvement that makes a check take a
minute would not be usable, so it is measured on every run and must not get
worse.

Citation precision and per-verdict recall are reported as diagnostics.

### Measurement design

- **Data.** SciFact `dev` (300 labelled claims, never used for any decision in
  Module 3 or here). A stratified sample of **40 claims per verdict, 120 in
  total**, picked at an even stride, so the sample is deterministic and the
  same claims are used in every run. (SUPPORT 124, CONTRADICT 64, NEI 112 in
  the full split: the stratified sample keeps CONTRADICT from being a small
  minority.)
- **Tuning data.** Every threshold of the enhancement is chosen on SciFact
  `train` claims only. Dev is touched once per configuration, to measure.
- **Normal fluctuation.** With 120 claims a metric moves by chance. Every
  result carries a **95% bootstrap interval** (2,000 resamples, fixed seed),
  and two systems are compared **claim by claim** with a paired bootstrap of
  the macro-F1 difference and McNemar's test. A gain counts only if the
  lower end of its interval is above zero; the "+30%" target is checked
  against that interval, not only against the point estimate.
- **Operational conditions.** The number of abstracts given to the judge is
  the main knob of a RAG system (more context = more chances to find the
  evidence, and more distractors). Each system is measured with **1, 3 and 5
  abstracts** (`RAG_MAX_SOURCES`), on top of the production similarity
  threshold 0.70. Latency is recorded for every claim.
- **Success criterion.** Verdict macro-F1 on dev, production condition (3
  abstracts), improves by **≥ 30% relative** to the baseline, with the paired
  95% interval of the difference above zero, and median latency does not grow.

### Hypothesis for the enhancement

The judge, not the retriever, is the bottleneck, and a small *generative*
model is the wrong tool for it: it has to read three abstracts at once,
compare the direction of a finding with the direction of the claim, and
produce structured output. The original SciFact system solved this step with
a *discriminative* model instead: score each sentence of the abstract as
entailing, contradicting or neutral to the claim. A modern NLI model
(DeBERTa-v3 trained on MNLI, FEVER-NLI and ANLI) does exactly this
comparison, and contradiction is one of its three trained classes rather than
something it has to infer from a prompt. Expected effect: CONTRADICT recall up
sharply, macro-F1 up, and latency down (no text generation).

---

## 2. Automated measurement

One command runs every measurement in this report, one after another:

```powershell
docker compose up -d                       # PostgreSQL + pgvector
cd backend; npm run verifier               # NLI verifier, in its own terminal
pwsh ../scripts/evaluate-all.ps1           # all runs + the final comparison
```

| Piece | What it does |
|---|---|
| [`backend/src/cli/evaluate-rag.ts`](../backend/src/cli/evaluate-rag.ts) | Runs the **real** pipeline (`RagService.check`, the same code as `POST /api/check`) over a deterministic stratified sample. `--engine llm\|nli` and `--max-sources N` set the condition. Writes one JSON line per claim (verdict, sources shown, per-abstract judgment, raw NLI scores, latency) and a summary: macro-F1 with a 95% bootstrap interval, per-verdict F1, precision/recall, confusion matrix, evidence-in-prompt rate, citation precision, latency median/p95. `--resume` continues after a crash and re-runs failed claims. |
| [`backend/src/cli/compare-runs.ts`](../backend/src/cli/compare-runs.ts) | Pairs two runs claim by claim: relative gain, paired bootstrap interval of the macro-F1 difference, probability that the gain is above 0 and above +30%, McNemar's test on correctness, latency. |
| [`backend/src/cli/tune-nli.ts`](../backend/src/cli/tune-nli.ts) | Grid search of the NLI thresholds on **train** only, replaying the stored scores through the service's own decision code; refuses dev files; cross-checks the choice on two halves of the train sample. |
| [`backend/src/evaluation/metrics.ts`](../backend/src/evaluation/metrics.ts) | Macro-F1, per-class scores, seeded bootstrap. Unit-tested in `metrics.spec.ts`. |
| [`scripts/evaluate-all.ps1`](../scripts/evaluate-all.ps1) | The whole sequence above, with the conditions. |

Raw results of every run: [`docs/eval/runs/`](eval/runs/); all pairwise
comparisons: [`comparisons.json`](eval/runs/comparisons.json).

**Lessons from building it.** Two runs were spoiled before the harness was
hardened, and both made it better:

- The laptop powered off hard (Windows Kernel-Power 41, the third time in this
  project) while the LLM baseline (GPU) and the NLI train run (all CPU cores)
  ran at the same time. Both runs had written every finished claim, so nothing
  was lost; since then the runs are strictly sequential, the verifier uses 4
  threads, and the LLM runs pause 1.5 s between claims.
- After the restart Ollama updated itself and was unreachable for a minute:
  77 train claims were recorded as errors, and the first threshold search
  treated them as "no evidence" (macro-F1 0.36 instead of 0.53). Now
  `--resume` re-runs failed claims and the tuner ignores them.

## 3. Baseline: the current system

The Module 3 system unchanged: `nomic-embed-text` retrieval, similarity
threshold 0.70, up to 3 abstracts, `llama3.2:3b` judging all of them in one
JSON-schema-constrained prompt. Dev, 120 claims (40 per verdict).
Raw: [`dev-baseline-llm-k3`](eval/runs/dev-baseline-llm-k3.summary.json).

| Metric | Value |
|---|---|
| **Verdict macro-F1** | **0.401** (95% CI 0.309–0.487) |
| F1: SUPPORT / CONTRADICT / NEI | 0.556 / **0.189** / 0.459 |
| Accuracy | 0.450 (0.358–0.533) |
| Evidence abstract in the prompt | 83.8% of claims with evidence |
| Citation precision | 0.518 |
| Latency median / p95 | 6.6 s / 12.8 s |

Confusion matrix (rows = SciFact label, columns = system verdict):

| | SUPPORT | CONTRADICT | NEI |
|---|---|---|---|
| **SUPPORT** | 35 | 3 | 2 |
| **CONTRADICT** | **30** | 5 | 5 |
| **NOT_ENOUGH_INFO** | **21** | 5 | 14 |

The diagnosis from Module 3 is now measured on independent data: the model
says SUPPORT to almost everything on the topic. **30 of 40 contradicted claims
are reported as supported**, and overall 51 of the 80 claims that are not
supported get "supported" (64%) — the most harmful error for a fact-checker.
In 84% of the claims with evidence the right abstract *was* in the prompt, so
the loss is in the judge, not in the retriever.

## 4. Enhancement: an NLI verifier

### Why this one

The options considered, against the diagnosis "the judge misreads the
evidence it is given":

| Option | Expected effect on verdict macro-F1 | Why not / why |
|---|---|---|
| Better retrieval (hybrid BM25, re-ranker, query rewriting) | Small | Evidence is already in the prompt for 84% of claims; the judge fails on those. |
| More prompt engineering of the 3B LLM | Small | Two prompt versions in Module 3 moved CONTRADICT recall from ~0 to 1 of 8; the model does not compare directions reliably. |
| A bigger LLM | Large | Does not fit 4 GB of VRAM locally; a hosted model would change the project's "local and free" premise. A model swap is also not a RAG technique. |
| **Sentence-level NLI verification** | **Large** | Contradiction is a trained class of NLI models, not something to coax out of a prompt. It is the label-prediction step of the original SciFact system (Wadden et al., 2020). Runs on CPU, no generation, so it is also faster. |

### How it works

```mermaid
flowchart LR
    C[Claim] --> R[Retrieve top-K<br/>pgvector, unchanged]
    R --> T{similarity ≥ 0.70?}
    T -- no --> N[NOT ENOUGH INFO]
    T -- yes --> S[Split each abstract<br/>into sentences]
    S --> V["NLI: sentence ⟶ claim<br/>DeBERTa-v3-base<br/>MNLI+FEVER+ANLI"]
    V --> M["Per abstract: max P(entail),<br/>max P(contradict) and their sentences"]
    M --> D{"thresholds +<br/>similarity gate"}
    D --> O[Verdict + the evidence sentence]
```

- [`verifier/server.py`](../verifier/server.py) — FastAPI service, model
  `MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli` (184M parameters, CPU). It
  pairs every sentence of every abstract with the claim and returns, per
  abstract, the highest entailment and contradiction probabilities and the
  sentences that produced them. It is used **zero-shot**: none of SciFact's
  labels were used to train it, so the dev evaluation stays independent.
- [`backend/src/rag/rag.verdict.ts`](../backend/src/rag/rag.verdict.ts)
  `judgeByNli` — the decision, in TypeScript and unit-tested: an abstract
  supports if its best entailment ≥ `VERIFIER_SUPPORT_THRESHOLD`, contradicts
  if its best contradiction ≥ `VERIFIER_CONTRADICT_THRESHOLD`, and is never
  evidence if its similarity to the claim is below `VERIFIER_MIN_SIMILARITY`.
  Between abstracts the surest one decides (the LLM path keeps "best-ranked
  decides").
- `VERDICT_ENGINE=llm|nli` switches the judge; retrieval, the threshold, the
  context selection and the response format are shared. The evidence
  sentence becomes the `finding` shown in the UI, so the user sees the exact
  sentence the verdict rests on.

## 5. Results after the enhancement

### Iteration 1 — NLI verifier with untuned thresholds (0.5 / 0.5)

Raw: [`dev-iter1-nli-untuned-k3`](eval/runs/dev-iter1-nli-untuned-k3.summary.json).

| Metric | Baseline | Iteration 1 |
|---|---|---|
| **Macro-F1** | 0.401 | **0.539** (0.449–0.629), **+34.5%** |
| F1: SUPPORT / CONTRADICT / NEI | 0.556 / 0.189 / 0.459 | 0.448 / **0.619** / 0.551 |
| CONTRADICT recall | 0.125 | **0.875** |
| False "supported" (of 80 non-supported claims) | 51 (64%) | **5 (6%)** |
| Latency median / p95 | 6.6 s / 12.8 s | **3.2 s** / 7.5 s |

The qualitative problem is solved: contradictions are found. But the
verifier now over-reports them: 20 supported and 18 NEI claims became
CONTRADICT. The paired interval of the gain is [+0.019, +0.255], so the gain
is real, but +30% is reached only by the point estimate (probability 61%).

**Why, and the argument for the next attempt.** Looked at on *train* claims
(not dev): NLI marks a sentence as contradicting when it is about a
neighbouring question — another population, another outcome. A quarter of all
abstracts shown for NEI claims got a contradiction probability above 0.95.
Such abstracts are, on average, less similar to the claim (Module 3 measured
top-1 similarity 0.827 for claims with evidence against 0.774 for claims
without). Hence: require the evidence abstract to be closer to the claim, and
re-tune the two probability thresholds together with this gate — on train.

### Iteration 2 — thresholds tuned on train, similarity gate

Tuning: 180 train claims (60 per verdict), 280 threshold sets replayed from
stored scores ([`tuning.json`](eval/runs/train-nli-tune-k3.tuning.json)):

| Train, 180 claims | Macro-F1 |
|---|---|
| Untuned (0.5 / 0.5, gate 0.70) | 0.527 |
| Best probability thresholds without a gate | 0.610 |
| **Chosen: support 0.30, contradict 0.97, gate 0.78** | **0.657** |
| Cross-check: tuned on half A → scored on half B | 0.645 (untuned 0.527) |
| Cross-check: tuned on half B → scored on half A | 0.578 (untuned 0.525) |

The gate is the main effect (with it, the contradiction threshold hardly
matters: 0.5 → 0.652, 0.97 → 0.657), and the improvement survives on the
held-out half in both directions, so it is not an artefact of the sample.
Chosen from the stable top of the grid, not the single best cell.

Dev, measured once with these values. Raw:
[`dev-iter2-nli-tuned-k3`](eval/runs/dev-iter2-nli-tuned-k3.summary.json).

| Metric | Baseline | Iteration 2 |
|---|---|---|
| **Macro-F1** | 0.401 (0.309–0.487) | **0.579** (0.486–0.665) |
| F1: SUPPORT / CONTRADICT / NEI | 0.556 / 0.189 / 0.459 | 0.507 / **0.629** / **0.602** |
| Accuracy | 0.450 | 0.583 |
| Precision of SUPPORT (how often "supported" is true) | 0.407 | **0.630** |
| Precision of CONTRADICT | 0.385 | **0.733** |
| False "supported" (of 80 non-supported claims) | 51 (64%) | **10 (12.5%)** |
| Citation precision | 0.518 | **0.622** |
| Latency median / p95 | 6.6 s / 12.8 s | **3.1 s / 7.5 s** |

| | SUPPORT | CONTRADICT | NEI |
|---|---|---|---|
| **SUPPORT** | 17 | 4 | 19 |
| **CONTRADICT** | 5 | 22 | 13 |
| **NOT_ENOUGH_INFO** | 5 | 4 | 31 |

**Is it above the normal fluctuation?** Paired comparison on the same 120
claims ([`compare-runs`](eval/runs/comparisons.json)):

| | Value |
|---|---|
| Macro-F1 gain | **+0.178, +44.4% relative** |
| 95% paired bootstrap interval of the gain | **[+0.055, +0.291]** — excludes zero |
| Relative gain, 95% interval | [+13.7%, +72.7%] |
| Probability that the NLI system is better | 99.7% |
| Probability that the gain is at least +30% | 81.8% |
| McNemar on correctness (only baseline right / only NLI right) | 23 / 39, χ² = 3.63, p ≈ 0.06 |

The target metric improved by 44%, and the improvement is clearly larger
than the sampling fluctuation (the interval of the difference lies entirely
above zero). The 30% threshold is exceeded by the point estimate with an 82%
bootstrap probability; with 120 claims the lower end of the interval is +14%,
which is the honest uncertainty of a sample this size. Accuracy (not the
target) improves too, at the edge of significance. Latency halved.

The trade-off is visible in the matrix: the verifier is cautious. 19 of 40
supported claims get "not enough info" — the verifier does not find a single
sentence that says the claim on its own. For a fact-checker this is the
right direction: "I could not confirm it" with a pointer to the abstracts is
far less harmful than the baseline's 64% false "supported".

### Operational conditions: 1, 3 and 5 abstracts

NLI: 120 claims per condition. LLM: 60 claims (20 per verdict, a subset of
the 120) for 1 and 5 abstracts, because each LLM run costs ~10 minutes of GPU
on a laptop that has already powered off under load. Like with like on the
common 60 claims:

| Abstracts per claim | Evidence in prompt | LLM macro-F1 | NLI macro-F1 | NLI gain | LLM median | NLI median |
|---|---|---|---|---|---|---|
| 1 | 72.5% | 0.427 | **0.542** | +27% | 2.7 s | **0.9 s** |
| 3 (production) | 83.8%* | 0.340 | **0.510** | +50% | 6.5 s | **2.7 s** |
| 5 | 92.5% | 0.394 | **0.530** | +35% | 8.4 s | **4.7 s** |

\* on the 120-claim sample; NLI on all 120 claims: k=1 0.571, k=3 0.579, k=5 0.589.

- NLI wins in every condition; on 60 claims the intervals are wide (each
  per-condition difference alone is not significant, P(better) 0.88–0.92),
  the 120-claim comparison above is the decisive one.
- **The LLM gets worse with more context** (k=1 0.427 → k=3 0.340): every
  extra abstract is another chance to "find" support. The NLI verifier scores
  each sentence independently, so extra abstracts do not hurt it: macro-F1 is
  flat to slightly rising from k=1 to k=5 (0.571 → 0.589 on 120 claims).
  Retrieval depth and judging are decoupled.
- k=1 with NLI is a good fast mode: 0.9 s median for 0.571 macro-F1.

## 6. Iterations and conclusions

| # | System | Dev macro-F1 (120) | vs. baseline | Median latency | Decision |
|---|---|---|---|---|---|
| 0 | Baseline: LLM judge (`llama3.2:3b`), 3 abstracts | 0.401 | — | 6.6 s | — |
| 1 | NLI verifier, untuned thresholds | 0.539 | +34.5% (CI of gain excludes 0) | 3.2 s | Keep the technique; fix over-reported contradictions |
| 2 | NLI verifier, thresholds + similarity gate tuned on train | **0.579** | **+44.4%** (gain CI [+0.055, +0.291]) | **3.1 s** | **Adopted: default `VERDICT_ENGINE=nli`** |

**Milestone conclusions**

1. **Choosing the metric was the main decision.** The retrieval metrics were
   near their ceiling and could not grow by 30% at all; the verdict metric
   showed where users are actually misled. Macro-F1, not accuracy, because
   accuracy hid that CONTRADICT was almost never produced.
2. **The bottleneck was the judge, and the fix was a different kind of
   model**, not a better prompt: a discriminative sentence-level NLI
   verifier, the classic SciFact architecture, turned CONTRADICT F1 from 0.19
   into 0.63 and cut false "supported" answers from 64% to 12.5%.
3. **Iteration 2 came from error analysis on train**, not from trying
   settings on dev: the dev split was measured once per configuration.
4. **Secondary metric improved as well:** median latency 6.6 s → 3.1 s, p95
   12.8 s → 7.5 s, and the verdict no longer needs the GPU.

**Limits and next steps**

- 120 dev claims give a ±0.09 interval on macro-F1. Measuring all 300 dev
  claims would narrow it; the LLM baseline on the remaining 180 claims is
  ~25 minutes of GPU, deferred because of the laptop's instability.
- The verifier is cautious on SUPPORT (recall 0.43): a claim whose evidence
  is spread over two sentences is not entailed by either alone. Next
  attempt: score neighbouring sentence pairs (`NLI_WINDOW=2`, already
  implemented, not yet evaluated) and the larger DeBERTa-v3-large NLI model
  (better calibrated, ~3× slower on CPU).
- The LLM is still used for nothing in the NLI path; it could write the
  user-facing explanation from the evidence sentence the verifier picked,
  without being allowed to change the verdict.
