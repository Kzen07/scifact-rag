# NLI verifier

The Module 4 enhancement: a small HTTP service that scores every sentence of
the retrieved abstracts against the claim with a natural-language-inference
model (`MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli`, CPU). The backend calls
it when `VERDICT_ENGINE=nli` and makes the decision itself. Why and how well it
works: [../docs/IMPROVEMENT-REPORT.md](../docs/IMPROVEMENT-REPORT.md).

```bash
cd verifier
python -m venv .venv                       # Python 3.13
.venv/Scripts/python -m pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m pip install -r requirements.txt
.venv/Scripts/python -m uvicorn server:app --port 8001   # or: npm run verifier (in backend/)
```

The first start downloads the model (~740 MB) into the Hugging Face cache.

| Variable | Default | Meaning |
|---|---|---|
| `NLI_MODEL` | `MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli` | Any NLI model with `entailment` / `contradiction` labels |
| `NLI_THREADS` | number of CPUs | CPU threads; 4 keeps a laptop responsive |
| `NLI_WINDOW` | `1` | 2 also scores pairs of neighbouring sentences |
| `NLI_DEVICE` | `cpu` | `cuda` if a GPU build of torch is installed |

`POST /verify` `{"claim": "...", "abstracts": [{"ref": 1, "text": "..."}]}` →
per abstract the highest entailment and contradiction probability and the
sentences that gave them. `GET /health` → model and device.
