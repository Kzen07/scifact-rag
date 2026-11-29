import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export const SCIFACT_SOURCE = 'scifact';

/** A document as the indexer sees it, whatever file it came from. */
export interface SourceDocument {
  /** Stable id: `<source>:<original id>`. The same on every run. */
  id: string;
  source: string;
  /** The id the dataset itself uses; evaluation labels refer to it. */
  externalId: string;
  title: string;
  sentences: string[];
  content: string;
  contentHash: string;
  metadata: Record<string, unknown>;
}

const corpusLineSchema = z.object({
  doc_id: z.number().int(),
  title: z.string().min(1),
  abstract: z.array(z.string()).min(1),
  structured: z.boolean(),
});

/**
 * SHA-256 over everything that ends up in the embedding. If it is unchanged,
 * the stored vectors are still correct and the document is skipped.
 */
export function contentHash(title: string, sentences: string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([title, sentences]))
    .digest('hex');
}

/**
 * Reads SciFact's `corpus.jsonl`. A malformed line or a repeated id stops the
 * run with the line number: indexing a partly broken file would hide the
 * problem inside the database.
 */
export async function readScifactCorpus(
  file: string,
  limit?: number,
): Promise<SourceDocument[]> {
  const lines = (await readFile(file, 'utf8'))
    .split('\n')
    .filter((line) => line.trim() !== '');

  const documents: SourceDocument[] = [];
  const seen = new Set<string>();

  for (const [index, line] of lines.slice(0, limit).entries()) {
    let parsed: z.infer<typeof corpusLineSchema>;
    try {
      parsed = corpusLineSchema.parse(JSON.parse(line));
    } catch (cause) {
      throw new Error(`${file}, line ${index + 1}: not a valid corpus record`, {
        cause,
      });
    }

    const externalId = String(parsed.doc_id);
    const id = `${SCIFACT_SOURCE}:${externalId}`;
    if (seen.has(id)) {
      throw new Error(
        `${file}, line ${index + 1}: duplicate doc_id ${externalId}`,
      );
    }
    seen.add(id);

    documents.push({
      id,
      source: SCIFACT_SOURCE,
      externalId,
      title: parsed.title,
      sentences: parsed.abstract,
      content: parsed.abstract.join(' '),
      contentHash: contentHash(parsed.title, parsed.abstract),
      metadata: {
        structured: parsed.structured,
        sentences: parsed.abstract.length,
      },
    });
  }

  return documents;
}
