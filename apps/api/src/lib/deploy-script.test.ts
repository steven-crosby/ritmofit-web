import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = decodeURIComponent(new URL('../../../..', import.meta.url).pathname);

describe('scripts/deploy.sh guards', () => {
  // The self-check builds throwaway git repos and runs node several times. Under heavy machine
  // load (an iOS build beside it) the old 5 s default was too tight (RF-243), so it has headroom.
  it('keeps deploy refusals, tags what it deployed and never prints secret values', () => {
    const result = spawnSync('bash', ['scripts/deploy.sh', '--self-check'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 65_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).toBe(0);
    expect(output).toContain('self-check passed');
    expect(output).toContain('empty secret alternative fails closed');
    expect(output).toContain('unexpected secret name is not printed');
    expect(output).toContain('bracketed log line fails without printing the payload');
    expect(output).toContain('bad smoke line fails before the request');
    expect(output).toContain('git guard and /tmp worktree');
    // RF-244: the deploy tag, its push, the deploy-alone guard and the live version check.
    for (const check of [
      'deploy tag name and message',
      'Worker and rollback versions for the tag message',
      'live version check passes a matching, unknown or untagged production',
      'live version check refuses a mismatch and shows the live source',
      '--accept-live with the live version id passes and is recorded',
      '--accept-live with a wrong or split version is refused',
      '--allow-batch alone does not clear a live version mismatch',
      'deploy guard refuses with no deploy tag unless --allow-batch',
      'deploy guard lets a deploy-alone change ship alone',
      'deploy guard refuses a deploy-alone batch and prints the steps',
      'deploy guard --allow-batch records the batch',
      'deploy tag pushes only its own ref',
      'failed tag push keeps the local tag and exits 3',
      'failed tag creation prints the message and exits 3',
      'a stop after the upload prints how to tag a kept deploy',
      'a failed upload says to check wrangler deployments status',
      'SIGTERM after upload exits 143 so EXIT reports the untagged deploy',
      'SIGHUP during upload exits 129 so EXIT reports the uncertain upload',
      'a second signal preserves the recovery hint, worktree cleanup and original exit',
      'repeated --accept-live is refused before any Git operation',
    ]) {
      expect(output).toContain(`self-check ok: ${check}`);
    }
    expect(output).not.toMatch(/SUPER_SECRET|ALSO_DO_NOT_PRINT|SECRET_BODY|SECRET_COOKIE/);
  }, 70_000);

  it('rejects a worktree created at the parent of the requested commit', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'ritmo-deploy-mutant-'));
    try {
      cpSync(join(repoRoot, 'scripts'), fixture, { recursive: true });
      const path = join(fixture, 'deploy.sh');
      const source = readFileSync(path, 'utf8');
      const checkout = 'git worktree add --detach "$wt" "$sha"';
      expect(source).toContain(checkout);
      writeFileSync(path, source.replace(checkout, 'git worktree add --detach "$wt" "$sha~1"'));

      const result = spawnSync('bash', [path, '--self-check'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 65_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.status, output).toBe(1);
      expect(output).toContain('self-check FAIL: git guard and /tmp worktree');
      expect(output).toMatch(/^self-check failed: 1$/m);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }, 70_000);
});
