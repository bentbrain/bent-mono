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

// Recognised Vercel error codes. Anything else is reported as unrecognised.
const knownCodes = new Set([
  'bad_request',
  'body_too_large',
  'forbidden',
  'internal_server_error',
  'invalid_digest',
  'invalid_file_size',
  'missing_files',
  'not_found',
  'payment_required',
  'rate_limited',
  'request_entity_too_large',
  'too_many_requests',
]);
const errorBody = z.object({ error: z.object({ code: z.string() }) });

// Vercel error messages can echo request values, including secrets sent in
// environment upserts, so only the operation, status and a known code are logged.
export function vercelFailure(operation: string, status: number, body: string) {
  let code = 'unrecognised';
  try {
    const parsed = errorBody.safeParse(JSON.parse(body));
    if (parsed.success && knownCodes.has(parsed.data.error.code)) code = parsed.data.error.code;
  } catch {
    // A body that is not JSON reports an unrecognised code.
  }
  return new Error(`Vercel ${operation} failed (${status}, ${code}).`);
}
