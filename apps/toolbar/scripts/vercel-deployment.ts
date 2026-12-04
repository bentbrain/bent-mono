import { createHash } from 'node:crypto';
import { z } from 'zod';

interface DeploymentFile {
  file: string;
  sha: string;
  size: number;
}

// Inline file data made the deployment request too large once a release carried
// two asset versions. Each distinct file is uploaded once by its SHA-1 digest and
// the deployment references it by digest and size.
export function prepareDeploymentFiles(entries: { file: string; contents: Buffer }[]) {
  const files: DeploymentFile[] = [];
  const uploads = new Map<string, Buffer>();
  const names = new Set<string>();
  for (const { file, contents } of entries) {
    if (names.has(file)) throw new Error(`Duplicate deployment file: ${file}`);
    names.add(file);
    const sha = createHash('sha1').update(contents).digest('hex');
    files.push({ file, sha, size: contents.length });
    uploads.set(sha, contents);
  }
  return { files, uploads };
}

export async function uploadDeploymentFiles(
  uploads: Map<string, Buffer>,
  upload: (sha: string, contents: Buffer) => Promise<void>,
  concurrency = 6,
) {
  const pending = [...uploads];
  const worker = async () => {
    for (let next = pending.shift(); next; next = pending.shift()) await upload(...next);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
}

const errorBody = z.object({
  error: z.object({ code: z.string().optional(), message: z.string().optional() }),
});

// Vercel error messages can echo request values, so only a bounded, redacted
// code and message reach the release log.
export function vercelFailure(status: number, body: string) {
  let code = 'unknown';
  let message = '';
  try {
    const parsed = errorBody.safeParse(JSON.parse(body));
    if (parsed.success) {
      if (parsed.data.error.code && /^[A-Za-z0-9_.-]{1,64}$/.test(parsed.data.error.code))
        code = parsed.data.error.code;
      message = parsed.data.error.message ?? '';
    }
  } catch {
    // A non-JSON body only reports the status and an unknown code.
  }
  const redacted = message
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, '[host]')
    .replace(/\b(?:prj|team|dpl|user|env|file|build|alias|domain|oac|icfg)_[A-Za-z0-9]+\b/g, '[id]')
    .replace(/[A-Za-z0-9+/=_-]{20,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return new Error(
    `Vercel release API failed (${status}, ${code})${redacted ? `: ${redacted}` : '.'}`,
  );
}
