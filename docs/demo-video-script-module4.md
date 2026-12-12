# Module 4 demo video — script (2–3 minutes)

Before recording: `docker compose up -d`, Ollama running, `npm run verifier`
and `npm run start` in `backend/`, the report open in the editor's Markdown
preview, the page open at <http://localhost:3000>.

| Time | Show | Say |
|---|---|---|
| 0:00–0:20 | README, the Module 4 note | "This is my SciFact claim checker from Module 3. In Module 4 I measured it, found the weak spot and improved it: verdict macro-F1 went from 0.40 to 0.58, plus 44 percent." |
| 0:20–0:50 | Report §1, the metrics table | "Retrieval was already near its ceiling: Recall@10 is 0.96, it cannot grow by 30 percent. What users get wrong is the verdict. So the target metric is macro-F1 over SUPPORT, CONTRADICT and NOT ENOUGH INFO, with latency as the secondary metric." |
| 0:50–1:10 | Report §3, the baseline confusion matrix | "The 3B LLM says 'supported' to almost everything: 30 of 40 contradicted claims came back as supported. The right abstract was in the prompt 84 percent of the time, so the judge is the problem." |
| 1:10–1:35 | Report §4 diagram, then `verifier/server.py` | "I replaced the LLM judge with a sentence-level NLI verifier, the label-prediction step of the original SciFact system: DeBERTa scores every sentence against the claim as entailment or contradiction. It runs zero-shot on CPU." |
| 1:35–1:55 | Terminal: `node dist/cli/compare-runs.js ../docs/eval/runs/dev-baseline-llm-k3.jsonl ../docs/eval/runs/dev-iter2-nli-tuned-k3.jsonl` | "The automated harness runs the real pipeline on 120 dev claims. Iteration 1 gave plus 34 percent; error analysis on train added a similarity gate. Iteration 2: plus 44 percent, the paired bootstrap interval of the gain is fully above zero, and latency halved." |
| 1:55–2:30 | The page: click both ALDH1 examples, open "How this answer was produced" | "Same paper, opposite claims: one is supported, one contradicted, and the page shows the exact sentence the verdict rests on, judged by the NLI engine in about two seconds." |
| 2:30–2:45 | Report §6 | "All iterations, conditions with 1, 3 and 5 abstracts, and the limits are in the report. Next steps: two-sentence windows and a larger NLI model." |
