import { CHARS_PER_TOKEN, estimateTokens } from './tokens.js';

export interface Chunk {
  index: number;
  /** Title + text: what is embedded (after the task prefix) and later shown to the LLM. */
  content: string;
  tokenCount: number;
}

/**
 * Turns one document into the chunks that get embedded.
 *
 * A document that fits the limit stays whole: an abstract is one line of
 * argument, and cutting it would separate a finding from its context. Only a
 * document that would otherwise be truncated by the embedding model is split,
 * on sentence boundaries, into parts of similar size, with the title repeated
 * in every chunk so each one still says what paper it belongs to.
 */
export function chunkDocument(
  title: string,
  sentences: string[],
  maxTokens: number,
): Chunk[] {
  const whole = `${title}\n${sentences.join(' ')}`;
  if (estimateTokens(whole) <= maxTokens) {
    return [{ index: 0, content: whole, tokenCount: estimateTokens(whole) }];
  }

  const header = `${title}\n`;
  const budgetChars = Math.floor(
    (maxTokens - estimateTokens(header)) * CHARS_PER_TOKEN,
  );
  if (budgetChars <= 0) {
    throw new Error(
      `The title alone exceeds the chunk limit of ${maxTokens} tokens: "${title.slice(0, 80)}..."`,
    );
  }

  const pieces = sentences.flatMap((s) => hardSplit(s, budgetChars));

  // Aim for parts of equal size instead of "as much as fits, then the rest":
  // a document just over the limit becomes two halves, not one full chunk and
  // a one-sentence leftover that is useless for search.
  const totalChars = pieces.reduce((sum, piece) => sum + piece.length + 1, -1);
  const targetChars = Math.ceil(
    totalChars / Math.ceil(totalChars / budgetChars),
  );

  const bodies: string[] = [];
  let current = '';
  for (const piece of pieces) {
    const candidate = current ? `${current} ${piece}` : piece;
    if (current && candidate.length > budgetChars) {
      bodies.push(current);
      current = piece;
    } else {
      current = candidate;
    }
    if (current.length >= targetChars) {
      bodies.push(current);
      current = '';
    }
  }
  if (current) bodies.push(current);

  return bodies.map((body, index) => {
    const content = header + body;
    return { index, content, tokenCount: estimateTokens(content) };
  });
}

/** A single sentence longer than the whole budget is cut by length. */
function hardSplit(sentence: string, maxChars: number): string[] {
  if (sentence.length <= maxChars) return [sentence];
  const parts: string[] = [];
  for (let start = 0; start < sentence.length; start += maxChars) {
    parts.push(sentence.slice(start, start + maxChars));
  }
  return parts;
}
