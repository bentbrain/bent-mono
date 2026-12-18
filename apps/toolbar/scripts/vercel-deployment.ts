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

// The first failure stops further uploads, aborts the rest and waits for them to
// settle before reporting the original error.
export async function uploadDeploymentFiles(
  uploads: Map<string, Buffer>,
  upload: (sha: string, contents: Buffer, signal: AbortSignal) => Promise<void>,
  concurrency = 6,
) {
  const pending = [...uploads];
  const controller = new AbortController();
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    for (let next = pending.shift(); next && !failure; next = pending.shift()) {
      try {
        await upload(next[0], next[1], controller.signal);
      } catch (error) {
        failure ??= { error };
        controller.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
  if (failure) throw failure.error;
}

const errorBody = z.object({
  error: z.object({ code: z.string().optional(), message: z.string().optional() }),
});
const safeCode = /^[a-z][a-z_]{0,63}$/;

// Vercel error messages can echo request values, including secrets sent in
// environment upserts. Keep a short printable reason and drop those values.
function redactVercelDetail(value: string) {
  return value
    .slice(0, 2_000)
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, '[host]')
    .replace(/\b(?:prj|team|dpl|user|env|file|build|alias|domain|oac|icfg)_[A-Za-z0-9]+\b/g, '[id]')
    .replace(/\b[A-Za-z0-9+/=_-]{12,}\b/g, '[redacted]')
    .replace(/\S*[!#$%^&*@]+\S*/g, '[redacted]')
    .replace(/\b(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,}\b/g, '[redacted]')
    .replace(/\b\d{8,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export function vercelFailure(operation: string, status: number, body: string) {
  let code = 'unrecognised';
  let detail = '';
  try {
    const parsed = errorBody.safeParse(JSON.parse(body));
    if (parsed.success) {
      if (parsed.data.error.code && safeCode.test(parsed.data.error.code))
        code = parsed.data.error.code;
      detail = redactVercelDetail(parsed.data.error.message ?? '');
    }
  } catch {
    detail = redactVercelDetail(body);
  }
  return new Error(
    `Vercel ${operation} failed (${status}, ${code}${detail ? `: ${detail}` : ''}).`,
  );
}
