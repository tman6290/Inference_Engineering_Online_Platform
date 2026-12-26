import {
  DEFAULT_BOOK_ID,
  DEFAULT_BOOK_SLUG,
  type BookAccent,
  type BookSourceKind,
  type GenerationJob,
  type GenerationJobStatus,
  type GenerationScope,
} from '@forward-pass/shared';
import type { Request } from 'express';
import type { Db } from '../db';

export type BookRecord = NonNullable<Awaited<ReturnType<Db['book']['findUnique']>>>;
export type GenerationJobRecord = NonNullable<
  Awaited<ReturnType<Db['generationJob']['findUnique']>>
>;

export const DEFAULT_BOOK_DATA = {
  id: DEFAULT_BOOK_ID,
  slug: DEFAULT_BOOK_SLUG,
  title: 'Inference Engineering',
  author: 'Philip Kiely',
  subtitle: 'Baseten Books, 2026',
  description:
    'Serving large language models and generative AI efficiently in production, from GPU fundamentals to zero-downtime deployment.',
  sourceKind: 'builtin' as const,
  accent: 'emerald' as const,
  isDefault: true,
};

/**
 * Idempotently ensures the built-in default book row exists so foreign keys and library views
 * always have a valid anchor for `DEFAULT_BOOK_ID`.
 */
export async function ensureDefaultBook(db: Db): Promise<BookRecord> {
  return db.book.upsert({
    where: { id: DEFAULT_BOOK_ID },
    create: DEFAULT_BOOK_DATA,
    update: {},
  });
}

/**
 * Looks up a book by `id` or `slug`. If `rawBookId` is omitted or blank, ensures and returns the
 * default book. Returns `null` when an explicit unknown book id/slug is requested.
 */
export async function resolveBook(db: Db, rawBookId?: string | null): Promise<BookRecord | null> {
  const trimmed = rawBookId?.trim();
  if (!trimmed || trimmed === DEFAULT_BOOK_ID || trimmed === DEFAULT_BOOK_SLUG) {
    return ensureDefaultBook(db);
  }
  return db.book.findFirst({
    where: {
      OR: [{ id: trimmed }, { slug: trimmed }],
    },
  });
}

/** Reads an optional book identifier from `?bookId=` query param or `x-book-id` header. */
export function requestBookId(req: Request): string | undefined {
  if (typeof req.query.bookId === 'string' && req.query.bookId.trim()) {
    return req.query.bookId.trim();
  }
  const header = req.header('x-book-id');
  if (typeof header === 'string' && header.trim()) {
    return header.trim();
  }
  return undefined;
}

export function bookAccentOf(value: string): BookAccent {
  switch (value) {
    case 'emerald':
    case 'amber':
    case 'cobalt':
    case 'crimson':
    case 'violet':
    case 'teal':
      return value;
    default:
      return 'emerald';
  }
}

export function bookSourceKindOf(value: string): BookSourceKind {
  switch (value) {
    case 'builtin':
    case 'pdf':
    case 'epub':
    case 'markdown':
      return value;
    default:
      return 'markdown';
  }
}

export function toGenerationJob(row: GenerationJobRecord): GenerationJob {
  const scope: GenerationScope =
    row.scope === 'chapter' || row.scope === 'glossary' ? row.scope : 'section';
  const status: GenerationJobStatus =
    row.status === 'running' || row.status === 'done' || row.status === 'failed'
      ? row.status
      : 'queued';
  return {
    id: row.id,
    bookId: row.bookId,
    scope,
    targetId: row.targetId,
    status,
    completedCount: row.completedCount,
    totalCount: row.totalCount,
    message: row.message,
    error: row.error,
    costUsd: row.costUsd,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
