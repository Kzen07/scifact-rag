"""NLI verifier for the SciFact claim checker (Module 4 enhancement).

Scores every sentence of every retrieved abstract against the claim with a
natural-language-inference model and returns, per abstract, the highest
"entails the claim" and "contradicts the claim" probabilities and the sentences
that produced them. The decision (thresholds, verdict) is made by the backend.

This is the label-prediction step of the original SciFact pipeline (Wadden et
al., 2020: retrieval -> rationale selection -> label prediction), done
zero-shot with a general NLI model: none of SciFact's labels are used to train
it, so the dev evaluation stays independent.

Run:  .venv/Scripts/python -m uvicorn server:app --port 8001   (from verifier/)
"""

from __future__ import annotations

import os
import re
import time

import torch
from fastapi import FastAPI
from pydantic import BaseModel, Field
from transformers import AutoModelForSequenceClassification, AutoTokenizer

MODEL_NAME = os.environ.get("NLI_MODEL", "MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli")
# Sentences joined into one premise. 1 = each sentence alone; 2 also scores
# every pair of neighbours, for findings split over two sentences.
WINDOW = int(os.environ.get("NLI_WINDOW", "1"))
BATCH_SIZE = int(os.environ.get("NLI_BATCH_SIZE", "32"))
MAX_LENGTH = 320

torch.set_num_threads(int(os.environ.get("NLI_THREADS", str(os.cpu_count() or 4))))
device = "cuda" if os.environ.get("NLI_DEVICE") == "cuda" and torch.cuda.is_available() else "cpu"

tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
model = AutoModelForSequenceClassification.from_pretrained(MODEL_NAME).to(device).eval()
labels = {name.lower(): index for index, name in model.config.id2label.items()}
ENTAILMENT = labels["entailment"]
CONTRADICTION = labels["contradiction"]

# Split after . ! ? when the next sentence starts with a capital or a digit.
# Abbreviations like "et al." are rare in abstracts and only cost a split.
SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9(\[])")


def split_sentences(text: str) -> list[str]:
    sentences = [s.strip() for s in SENTENCE_END.split(text) if len(s.strip()) > 15]
    return sentences or [text.strip()]


def premises(sentences: list[str]) -> list[str]:
    result = list(sentences)
    for size in range(2, WINDOW + 1):
        result += [" ".join(sentences[i : i + size]) for i in range(len(sentences) - size + 1)]
    return result


@torch.inference_mode()
def score(pairs: list[tuple[str, str]]) -> torch.Tensor:
    """Probabilities [entailment, neutral, contradiction order of the model] per pair."""
    out = []
    for start in range(0, len(pairs), BATCH_SIZE):
        batch = pairs[start : start + BATCH_SIZE]
        encoded = tokenizer(
            [p for p, _ in batch],
            [h for _, h in batch],
            truncation="only_first",
            max_length=MAX_LENGTH,
            padding=True,
            return_tensors="pt",
        ).to(device)
        out.append(model(**encoded).logits.softmax(-1).cpu())
    return torch.cat(out)


class Abstract(BaseModel):
    ref: int
    title: str = ""
    text: str


class VerifyRequest(BaseModel):
    claim: str = Field(min_length=1, max_length=2000)
    abstracts: list[Abstract] = Field(max_length=20)


app = FastAPI(title="SciFact NLI verifier")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "model": MODEL_NAME, "device": device, "window": WINDOW}


@app.post("/verify")
def verify(request: VerifyRequest) -> dict:
    started = time.perf_counter()
    spans: list[tuple[int, int]] = []  # [start, end) of each abstract's premises
    all_premises: list[str] = []
    for abstract in request.abstracts:
        own = premises(split_sentences(abstract.text))
        spans.append((len(all_premises), len(all_premises) + len(own)))
        all_premises += own

    probs = score([(p, request.claim) for p in all_premises]) if all_premises else None

    results = []
    for abstract, (start, end) in zip(request.abstracts, spans):
        entail = probs[start:end, ENTAILMENT]
        contra = probs[start:end, CONTRADICTION]
        e, c = int(entail.argmax()), int(contra.argmax())
        results.append(
            {
                "ref": abstract.ref,
                "entailment": round(float(entail[e]), 4),
                "contradiction": round(float(contra[c]), 4),
                "supportSentence": all_premises[start + e],
                "contradictSentence": all_premises[start + c],
                "sentences": end - start,
            }
        )

    return {
        "model": MODEL_NAME,
        "pairs": len(all_premises),
        "ms": round((time.perf_counter() - started) * 1000),
        "abstracts": results,
    }
