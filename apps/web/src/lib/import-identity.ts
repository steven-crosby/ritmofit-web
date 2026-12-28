import { providerTrackIdAliases } from '@ritmofit/music';
import type { Provider } from '@ritmofit/shared';
import { ApiError } from './api.js';

/** Class membership key shared by equivalent provider references. */
export function providerTrackKey(provider: Provider, providerTrackId: string): string {
  const alias = providerTrackIdAliases(provider, providerTrackId)[1];
  const id = alias && alias < providerTrackId ? alias : providerTrackId;
  return `${provider}:${id}`;
}

// Only the guarded snapshot conflict can be rebuilt. It may include a
// concurrent duplicate, so rebuilding must still recheck membership.
export function staleImportSnapshot(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === 'CONFLICT' &&
    error.message === 'The class changed during import. Retry to use its current order.'
  );
}
