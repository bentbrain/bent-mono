import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const invoke = promisify(execFile);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const releaseShaSchema = z.string().regex(/^[a-f0-9]{40}$/);

export function toolbarReleaseSource(environment: NodeJS.ProcessEnv) {
  if (
    environment.GITHUB_ACTIONS !== 'true' ||
    environment.GITHUB_REPOSITORY !== 'bentbrain/bent-mono' ||
    environment.GITHUB_REF !== 'refs/heads/main' ||
    !['workflow_dispatch', 'workflow_run'].includes(environment.GITHUB_EVENT_NAME ?? '')
  )
    throw new Error('Toolbar releases require the protected canonical main pipeline.');
  return releaseShaSchema.parse(environment.RELEASE_SHA);
}

// The shared gate validates the actual event file, clean checkout, current
// main, authoritative Quality attempt and the review and security evidence of
// every pull request merged since the previous release.
export function toolbarReleaseCheckArgs(environment: NodeJS.ProcessEnv) {
  const sha = toolbarReleaseSource(environment);
  const previous = releaseShaSchema.parse(environment.PREVIOUS_RELEASE);
  return ['--sha', sha, '--app', 'toolbar', '--previous', previous];
}

export async function requireToolbarRelease() {
  const sha = toolbarReleaseSource(process.env);
  const args = toolbarReleaseCheckArgs(process.env);
  await invoke(process.execPath, ['scripts/require-release-checks.mjs', ...args], {
    cwd: root,
    env: process.env,
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  return sha;
}
