/**
 * Typed HTTP errors thrown by routes/helpers and rendered to the standard
 * `{ error: { code, message } }` envelope by the app's `onError` (conventions.md).
 * Throwing keeps route handlers thin — no per-route error plumbing.
 */
import { ProviderError } from '@ritmofit/music';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class HttpError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

/**
 * True when a thrown DB error is a SQLite UNIQUE-constraint violation (→ map to
 * 409). Drizzle wraps the driver error, so walk the `cause` chain — the SQLite
 * message lives several levels down, not on the top-level `.message`.
 */
export function isUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current != null && depth < 10; depth++) {
    const message = current instanceof Error ? current.message : String(current);
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/i.test(message)) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/** Return bounded diagnostics. Drizzle puts SQL and bound values in its message,
 * and a D1 cause can echo those same values. Never pass error objects to a logger. */
export function safeErrorSummary(err: unknown): string {
  if (err instanceof Error && ('query' in err || 'params' in err)) {
    const cause = err.cause instanceof Error ? err.cause.message : '';
    // Only emit recognized database categories, never arbitrary driver text.
    const category =
      /\b(SQLITE_(?:CONSTRAINT|ERROR|BUSY|LOCKED|READONLY|FULL|IOERR)|D1_ERROR)\b/.exec(cause);
    return category ? `QueryError: ${category[1]}` : 'QueryError';
  }
  // Provider adapters construct these messages from checked response metadata.
  if (err instanceof ProviderError) return `${err.name}: ${err.message}`;
  if (err instanceof HttpError) return `HttpError: ${err.status} ${err.code}`;
  if (err instanceof TypeError) return 'TypeError';
  if (err instanceof Error) return 'Error';
  return 'Unknown error';
}
