import { ProviderError, ProviderTokenError } from '@ritmofit/music';
import { describe, it, expect } from 'vitest';
import { isUniqueViolation, safeErrorSummary } from './errors.js';

describe('isUniqueViolation', () => {
  it('detects the SQLite message at the top level', () => {
    expect(isUniqueViolation(new Error('UNIQUE constraint failed: x.y'))).toBe(true);
  });

  it('detects it nested in the cause chain (how Drizzle wraps D1 errors)', () => {
    const driver = new Error(
      'UNIQUE constraint failed: track_provider_ids.provider, track_provider_ids.provider_track_id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)',
    );
    const d1 = new Error('D1_ERROR: …', { cause: driver });
    const drizzle = new Error('Failed query: insert into …', { cause: d1 });
    expect(isUniqueViolation(drizzle)).toBe(true);
  });

  it('is false for unrelated errors', () => {
    expect(isUniqueViolation(new Error('Failed query: something else'))).toBe(false);
    expect(isUniqueViolation('not even an error')).toBe(false);
  });
});

describe('safeErrorSummary', () => {
  it('keeps only the database category when both the wrapper and cause contain fixture values', () => {
    const cause = new Error('D1_ERROR: private email fixture@example.test');
    const err = Object.assign(new Error('Failed query: insert ciphertext-fixture', { cause }), {
      query: 'insert fixture',
      params: ['reset-token-fixture', 'ciphertext-fixture'],
    });
    expect(safeErrorSummary(err)).toBe('QueryError: D1_ERROR');
    err.cause = new Error('ciphertext-fixture');
    expect(safeErrorSummary(err)).toBe('QueryError');
  });

  it('drops upstream provider messages and reports only the token endpoint HTTP status', () => {
    const err = new ProviderError('spotify', 'upstream response containing ciphertext-fixture');
    expect(safeErrorSummary(err)).toBe('ProviderError');
    const token = new ProviderTokenError('spotify', 'private label', 401, 'fixture_secret');
    expect(safeErrorSummary(token)).toBe('ProviderTokenError: 401');
  });

  it('does not stringify unfamiliar thrown values or messages', () => {
    expect(safeErrorSummary('ciphertext-fixture')).toBe('Unknown error');
    expect(safeErrorSummary(new TypeError('token-fixture'))).toBe('TypeError');
  });
});
