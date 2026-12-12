# Runs every measurement of docs/IMPROVEMENT-REPORT.md, one after another.
#
#   pwsh scripts/evaluate-all.ps1            # everything
#   pwsh scripts/evaluate-all.ps1 -SkipLlm   # only the NLI runs (no GPU)
#
# Needs: PostgreSQL (docker compose up -d), Ollama, and for the NLI runs the
# verifier (`npm run verifier` in backend/). Every run appends one JSON line
# per claim to docs/eval/runs/ and is started with --resume, so after a crash
# the script can simply be started again and continues where it stopped.
# Runs are sequential on purpose: on the development laptop the GPU (LLM)
# and a full-CPU job (NLI) at the same time caused a hard power-off.
param([switch]$SkipLlm, [int]$PerClass = 40, [int]$PerClassLlmConditions = 20)

$ErrorActionPreference = 'Stop'
$backend = Join-Path $PSScriptRoot '..\backend'
Set-Location $backend
npm run build | Out-Null

function Invoke-Run($tag, $engine, $k, $perClass, $envVars = @{}, $pauseMs = 0) {
  Write-Host "`n=== $tag (engine $engine, $k abstract(s), $perClass claims per verdict) ==="
  foreach ($name in $envVars.Keys) { Set-Item "env:$name" $envVars[$name] }
  try {
    node dist/cli/evaluate-rag.js --split dev --per-class $perClass --engine $engine `
      --max-sources $k --tag $tag --pause-ms $pauseMs --resume |
      Select-String -Pattern 'Resuming|"macroF1"|"accuracy"|"median"' | ForEach-Object { $_.Line }
  } finally {
    foreach ($name in $envVars.Keys) { Remove-Item "env:$name" -ErrorAction SilentlyContinue }
  }
}

$untuned = @{ VERIFIER_SUPPORT_THRESHOLD = '0.5'; VERIFIER_CONTRADICT_THRESHOLD = '0.5'; VERIFIER_MIN_SIMILARITY = '0.7' }
$tuned = @{ VERIFIER_SUPPORT_THRESHOLD = '0.3'; VERIFIER_CONTRADICT_THRESHOLD = '0.97'; VERIFIER_MIN_SIMILARITY = '0.78' }

# Baseline: the Module 3 system (LLM judge), production condition.
if (-not $SkipLlm) { Invoke-Run 'baseline-llm-k3' 'llm' 3 $PerClass @{} 1500 }

# Iteration 1: NLI verifier with untuned thresholds.
Invoke-Run 'iter1-nli-untuned-k3' 'nli' 3 $PerClass $untuned
# Iteration 2: NLI verifier with thresholds tuned on train.
Invoke-Run 'iter2-nli-tuned-k3' 'nli' 3 $PerClass $tuned

# Operational conditions: 1 and 5 abstracts per claim.
Invoke-Run 'iter2-nli-tuned-k1' 'nli' 1 $PerClass $tuned
Invoke-Run 'iter2-nli-tuned-k5' 'nli' 5 $PerClass $tuned
if (-not $SkipLlm) {
  Invoke-Run 'baseline-llm-k1' 'llm' 1 $PerClassLlmConditions @{} 1500
  Invoke-Run 'baseline-llm-k5' 'llm' 5 $PerClassLlmConditions @{} 1500
}

Write-Host "`n=== Comparison: baseline vs. iteration 2, production condition ==="
node dist/cli/compare-runs.js ../docs/eval/runs/dev-baseline-llm-k3.jsonl ../docs/eval/runs/dev-iter2-nli-tuned-k3.jsonl
