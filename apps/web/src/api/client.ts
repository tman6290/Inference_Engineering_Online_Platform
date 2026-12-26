import { apiErrorSchema, DEFAULT_BOOK_ID } from '@forward-pass/shared';
import type { z } from 'zod';

export const ACTIVE_BOOK_STORAGE_KEY = 'fp:active-book';

let memoryActiveBookId: string | null = null;

/** Reads the active book id from localStorage safely, defaulting to DEFAULT_BOOK_ID. */
export function getActiveBookId(): string {
  try {
    const stored = window.localStorage.getItem(ACTIVE_BOOK_STORAGE_KEY);
    if (stored && stored.trim().length > 0) {
      const next = stored.trim();
      memoryActiveBookId = next;
      return next;
    }
    memoryActiveBookId = null;
    return DEFAULT_BOOK_ID;
  } catch {
    // Fallback to in-memory value when storage is unavailable (private browsing / restricted env).
    return memoryActiveBookId ?? DEFAULT_BOOK_ID;
  }
}

/** Persists the active book id in memory and localStorage safely. */
export function setActiveBookId(id: string): void {
  const next = id.trim() || DEFAULT_BOOK_ID;
  memoryActiveBookId = next;
  try {
    window.localStorage.setItem(ACTIVE_BOOK_STORAGE_KEY, next);
  } catch {
    // Ignore storage errors (private browsing / restricted environments).
  }
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

/**
 * A failure worth retrying: no answer at all, or the host or its proxy failing (a sleeping API
 * host takes up to a minute to wake). Answers the API itself gave, like 401 or 429, are final.
 */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return true;
  return error.status === 408 || error.status >= 500;
}

/** Retry delays for transient failures: 1, 2, 4, 8, then 15 s, about a minute in all. */
export const retryDelay = (attempt: number): number => Math.min(1000 * 2 ** attempt, 15_000);
export const MAX_RETRIES = 6;

export const retryTransient = (failureCount: number, error: unknown): boolean =>
  failureCount < MAX_RETRIES && isTransient(error);

interface RequestOptions<S extends z.ZodType | undefined> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Overrides the active book id sent in x-book-id for this request. */
  bookId?: string;
  /** Parses the JSON response. Omit for empty responses. */
  schema?: S;
}

function buildHeaders(
  path: string,
  extra?: Record<string, string>,
  bookId?: string,
): Record<string, string> | undefined {
  const headers: Record<string, string> = { ...extra };
  if (path.startsWith('/api/')) {
    const resolvedBookId = bookId ?? getActiveBookId();
    if (resolvedBookId) headers['x-book-id'] = resolvedBookId;
  }
  return Object.keys(headers).length ? headers : undefined;
}

async function parseErrorResponse(res: Response): Promise<ApiRequestError> {
  const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null));
  const error = parsed.success ? parsed.data : null;
  return new ApiRequestError(
    res.status,
    error?.error ?? 'request_failed',
    error?.message ?? `Request failed (${res.status}).`,
    error?.fields,
  );
}

/** Calls the API on the same origin with the session cookie, and turns error bodies into ApiRequestError. */
export async function api<S extends z.ZodType | undefined = undefined>(
  path: string,
  { method = 'GET', body, bookId, schema }: RequestOptions<S> = {},
): Promise<S extends z.ZodType ? z.infer<S> : void> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: buildHeaders(
      path,
      body === undefined ? undefined : { 'content-type': 'application/json' },
      bookId,
    ),
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!res.ok) throw await parseErrorResponse(res);

  if (!schema) return undefined as never;
  return schema.parse(await res.json()) as never;
}

interface UploadOptions<S extends z.ZodType | undefined> {
  method?: 'POST' | 'PUT';
  body: Blob | File | ArrayBuffer;
  headers?: Record<string, string>;
  bookId?: string;
  schema?: S;
}

/** Sends raw binary payloads (PDFs, cover images) to the API with the session cookie and x-book-id. */
export async function apiUpload<S extends z.ZodType | undefined = undefined>(
  path: string,
  { method = 'POST', body, headers, bookId, schema }: UploadOptions<S>,
): Promise<S extends z.ZodType ? z.infer<S> : void> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: buildHeaders(path, headers, bookId),
    body,
  });

  if (!res.ok) throw await parseErrorResponse(res);

  if (!schema) return undefined as never;
  return schema.parse(await res.json()) as never;
}
