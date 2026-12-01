// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  authorizeAppleSession,
  endProviderSession,
  finishAppleSignOut,
} from './provider-session.js';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('only unauthorizes an existing MusicKit session for the selected service or Sign out', async () => {
  const instance = { isAuthorized: true, unauthorize: vi.fn(async () => {}) };
  vi.stubGlobal('MusicKit', { getInstance: () => instance });
  endProviderSession('spotify');
  endProviderSession('soundcloud');
  expect(instance.unauthorize).not.toHaveBeenCalled();
  await endProviderSession('apple_music');
  expect(instance.unauthorize).toHaveBeenCalledTimes(1);
  await endProviderSession();
  expect(instance.unauthorize).toHaveBeenCalledTimes(2);
});

it('discards consent completed after Disconnect', async () => {
  let finish!: (token: string) => void;
  const instance = {
    isAuthorized: false,
    authorize: () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    unauthorize: vi.fn(async () => {}),
  };
  const token = authorizeAppleSession(instance);
  endProviderSession('apple_music');
  finish('old-user-token');
  await expect(token).rejects.toThrow('cancelled');
  expect(instance.unauthorize).toHaveBeenCalledOnce();
});

it('consumes a pending sign-out when MusicKit is first used on the next page', async () => {
  endProviderSession('apple_music');
  vi.resetModules();
  const { finishAppleSignOut } = await import('./provider-session.js');
  const restored = { isAuthorized: true, unauthorize: vi.fn(async () => {}) };
  await finishAppleSignOut(restored);
  await finishAppleSignOut(restored);
  expect(restored.unauthorize).toHaveBeenCalledOnce();
});

it('retries a failed SDK sign-out before trusting a remembered grant', async () => {
  const instance = {
    isAuthorized: true,
    unauthorize: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined),
  };
  vi.stubGlobal('MusicKit', { getInstance: () => instance });
  await expect(endProviderSession('apple_music')).rejects.toThrow('offline');
  await finishAppleSignOut(instance);
  expect(instance.unauthorize).toHaveBeenCalledTimes(2);
});
