import { STALE_WRITE_CODE } from '@ritmofit/shared';
import { eq, sql, type Column } from 'drizzle-orm';
import { HttpError } from './errors.js';

/**
 * Build a Drizzle `.set()` patch from a validated partial-update body.
 *
 * The body is a Zod-parsed `updateXSchema` (`createXSchema.partial()`), so it holds
 * ONLY the fields the client actually sent — spreading it sets exactly those
 * columns, and `updatedAt` is always bumped. This replaces the per-route
 * `if ('field' in body) patch.field = body.field ?? null` ladders, which had to be
 * hand-edited (and kept in sync) for every mutable column.
 */
export function buildPatch<T extends object>(body: T): T & { updatedAt: number } {
  return { ...body, updatedAt: Date.now() };
}

/** Bump the stored value inside the UPDATE, including within one clock tick. */
export function nextUpdatedAt(column: Column) {
  return sql`max(${column} + 1, ${Date.now()})`;
}

export function expectedUpdatedAtWhere(column: Column, expected: number | undefined) {
  return expected === undefined ? undefined : eq(column, expected);
}

export function throwStaleWrite(): never {
  throw new HttpError(412, STALE_WRITE_CODE, 'This edit is stale. Refresh before saving again.');
}
