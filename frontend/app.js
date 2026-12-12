// @ts-check
// The whole UI: send a claim to POST /api/check and render the answer.
// Plain browser JavaScript on purpose, so the page needs no build step; the
// types below are checked by editors through the `@ts-check` comment.

/**
 * @typedef {'SUPPORT' | 'CONTRADICT' | 'NOT_ENOUGH_INFO'} Verdict
 * @typedef {'SUPPORTS' | 'CONTRADICTS' | 'NOT_ENOUGH_INFO'} Relation
 *
 * @typedef {object} Source
 * @property {number} ref        number of the abstract in the prompt
 * @property {string} docId      the paper's original id in SciFact
 * @property {string} title
 * @property {number} similarity cosine similarity to the claim
 * @property {Relation} relation what the model concluded about this abstract
 * @property {string} finding
 * @property {boolean} cited     true when the verdict is based on this abstract
 * @property {string} text
 *
 * @typedef {object} ClaimCheck
 * @property {string} claim
 * @property {Verdict} verdict
 * @property {string} explanation
 * @property {Source[]} sources
 * @property {{ candidates: number, belowThreshold: number, overBudget: number,
 *   minSimilarity: number, topSimilarity: number | null,
 *   contextTokenBudget: number }} retrieval
 * @property {{ model: string, promptTokens: number, completionTokens: number,
 *   truncated: boolean } | null} llm
 * @property {'llm' | 'nli'} engine
 * @property {{ model: string, pairs: number } | null} verifier
 * @property {{ retrieval: number, llm: number, total: number }} timingsMs
 */

const MIN_CLAIM_LENGTH = 10;

/** @type {Record<Verdict, string>} */
const VERDICT_TEXT = {
  SUPPORT: 'Supported',
  CONTRADICT: 'Contradicted',
  NOT_ENOUGH_INFO: 'Not enough information',
};

/** @type {Record<Relation, string>} */
const RELATION_TEXT = {
  SUPPORTS: 'Supports the claim',
  CONTRADICTS: 'Contradicts the claim',
  NOT_ENOUGH_INFO: 'Related, but not evidence',
};

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return /** @type {T} */ (element);
}

/** @type {HTMLFormElement} */
const form = byId('claim-form');
/** @type {HTMLTextAreaElement} */
const claimInput = byId('claim');
/** @type {HTMLButtonElement} */
const submitButton = byId('submit');
const statusLine = byId('status');
const result = byId('result');

/**
 * Creates an element. Text always goes through `textContent`: abstracts and
 * model output are untrusted and must never be inserted as HTML.
 *
 * @param {string} tag
 * @param {{ className?: string, text?: string }} [options]
 */
function el(tag, options = {}) {
  const element = document.createElement(tag);
  if (options.className) element.className = options.className;
  if (options.text !== undefined) element.textContent = options.text;
  return element;
}

/**
 * @param {string} message
 * @param {boolean} [isError]
 */
function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle('error', isError);
}

/** @param {Source} source */
function renderSource(source) {
  const item = el('li', { className: source.cited ? 'source cited' : 'source' });

  const title = el('h3', { className: 'source-title' });
  title.append(
    el('span', { className: 'source-ref', text: `[${source.ref}] ` }),
    source.title,
  );

  const meta = el('p', { className: 'source-meta' });
  const similarity = el('span', { className: 'similarity' });
  const bar = el('span', { className: 'similarity-bar' });
  const fill = el('span');
  fill.style.width = `${Math.round(Math.max(0, Math.min(1, source.similarity)) * 100)}%`;
  bar.append(fill);
  similarity.append(`Similarity ${source.similarity.toFixed(3)}`, bar);

  const chip = el('span', {
    className: 'chip',
    text: RELATION_TEXT[source.relation],
  });
  chip.dataset.relation = source.relation;

  meta.append(
    el('span', { text: `SciFact document ${source.docId}` }),
    similarity,
    chip,
  );
  if (source.cited) meta.append(el('strong', { text: 'Evidence for the verdict' }));

  item.append(title, meta);

  if (source.finding && source.finding.toLowerCase() !== 'none') {
    const finding = el('p', { className: 'finding' });
    finding.append(
      el('span', { className: 'finding-label', text: 'Finding named by the model: ' }),
      source.finding,
    );
    item.append(finding);
  }

  const details = el('details');
  details.append(
    el('summary', { text: 'Show abstract' }),
    el('p', { className: 'abstract', text: source.text }),
  );
  item.append(details);

  return item;
}

/** @param {ClaimCheck} data */
function renderPipeline(data) {
  const { retrieval, llm, verifier, timingsMs } = data;
  /** @type {[string, string][]} */
  const rows = [
    ['Nearest chunks fetched', String(retrieval.candidates)],
    [
      'Similarity threshold',
      `${retrieval.minSimilarity} (${retrieval.belowThreshold} chunk(s) below it were dropped)`,
    ],
    [
      'Best similarity found',
      retrieval.topSimilarity === null ? 'none' : retrieval.topSimilarity.toFixed(3),
    ],
    [
      'Token budget for abstracts',
      `${retrieval.contextTokenBudget} (${retrieval.overBudget} chunk(s) did not fit)`,
    ],
    [
      'Verdict engine',
      llm
        ? `LLM ${llm.model}: ${llm.promptTokens} prompt tokens, ${llm.completionTokens} answer tokens`
        : verifier
          ? `NLI ${verifier.model}: ${verifier.pairs} sentence-claim pairs scored`
          : 'not called: nothing passed the threshold',
    ],
    [
      'Time',
      `search ${timingsMs.retrieval} ms, model ${(timingsMs.llm / 1000).toFixed(1)} s, total ${(timingsMs.total / 1000).toFixed(1)} s`,
    ],
  ];

  const list = byId('pipeline');
  list.replaceChildren();
  for (const [term, value] of rows) {
    list.append(el('dt', { text: term }), el('dd', { text: value }));
  }
}

/** @param {ClaimCheck} data */
function render(data) {
  byId('verdict').dataset.verdict = data.verdict;
  byId('verdict-value').textContent = VERDICT_TEXT[data.verdict];
  byId('explanation').textContent = data.explanation;
  // The warning matters only when a model actually produced the verdict.
  byId('caution').hidden = data.llm === null && data.verifier === null;

  const cited = data.sources.filter((source) => source.cited).length;
  byId('sources-note').textContent =
    data.sources.length === 0
      ? `No abstract reached the similarity threshold of ${data.retrieval.minSimilarity}` +
        (data.retrieval.topSimilarity === null
          ? '.'
          : `; the closest one scored ${data.retrieval.topSimilarity.toFixed(3)}.`)
      : `Abstracts shown to the model: ${data.sources.length}. Cited as evidence: ${cited}. ` +
        'Similarity measures how close an abstract is to the claim, not whether it agrees with it.';

  byId('sources').replaceChildren(...data.sources.map(renderSource));
  renderPipeline(data);
  result.hidden = false;
}

/** @param {string} claim */
async function checkClaim(claim) {
  const response = await fetch('/api/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claim }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = Array.isArray(body?.message)
      ? body.message.join('; ')
      : (body?.message ?? `The server answered ${response.status}`);
    throw new Error(message);
  }
  return /** @type {ClaimCheck} */ (body);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const claim = claimInput.value.trim();
  if (claim.length < MIN_CLAIM_LENGTH) {
    setStatus(`Enter a claim of at least ${MIN_CLAIM_LENGTH} characters.`, true);
    claimInput.focus();
    return;
  }

  submitButton.disabled = true;
  result.hidden = true;
  setStatus(
    'Searching the abstracts and asking the model… The first request after a pause can take up to a minute while the model loads.',
  );

  try {
    render(await checkClaim(claim));
    setStatus('');
  } catch (error) {
    setStatus(
      error instanceof Error ? error.message : 'Something went wrong.',
      true,
    );
  } finally {
    submitButton.disabled = false;
  }
});

for (const button of document.querySelectorAll('.example')) {
  button.addEventListener('click', () => {
    claimInput.value = (button.textContent ?? '').trim();
    claimInput.focus();
  });
}
