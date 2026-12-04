import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  prepareDeploymentFiles,
  uploadDeploymentFiles,
  vercelFailure,
} from '../scripts/vercel-deployment.js';

const sha1 = (contents: Buffer) => createHash('sha1').update(contents).digest('hex');

void test('deployment requests reference uploaded files by digest so retained releases stay small', async () => {
  const active = 'a'.repeat(40);
  const next = 'b'.repeat(40);
  const asset = (seed: number) => Buffer.alloc(1024 * 1024, seed);
  const entries: { file: string; contents: Buffer }[] = [];
  // Twelve MiB of distinct assets, each also copied under the release path.
  for (let index = 0; index < 6; index += 1) {
    entries.push({ file: `.vercel/output/static/chunk-${index}.js`, contents: asset(index) });
    entries.push({
      file: `.vercel/output/static/assets/${next}/chunk-${index}.js`,
      contents: asset(index),
    });
    entries.push({
      file: `.vercel/output/static/assets/${active}/chunk-${index}.js`,
      contents: asset(index + 6),
    });
  }
  const { files, uploads } = prepareDeploymentFiles(entries);
  assert.equal(files.length, entries.length);
  assert.equal(uploads.size, 12);
  for (const [index, file] of files.entries()) {
    const contents = entries[index]?.contents;
    assert.ok(contents);
    assert.deepEqual(file, {
      file: entries[index]?.file,
      sha: sha1(contents),
      size: contents.length,
    });
    assert.deepEqual(uploads.get(file.sha), contents);
  }
  // The inline payload for these files exceeded the size Vercel accepted.
  assert.ok(Buffer.byteLength(JSON.stringify({ files })) < 16 * 1024);

  const uploaded: string[] = [];
  let running = 0;
  let peak = 0;
  await uploadDeploymentFiles(
    uploads,
    async (sha, contents) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      assert.equal(sha, sha1(contents));
      uploaded.push(sha);
      running -= 1;
    },
    4,
  );
  assert.deepEqual(uploaded.toSorted(), [...uploads.keys()].toSorted());
  assert.equal(peak, 4);

  assert.throws(() =>
    prepareDeploymentFiles([
      { file: 'same', contents: asset(1) },
      { file: 'same', contents: asset(2) },
    ]),
  );
});

void test('a failed upload stops the batch and settles in-flight uploads before reporting', async () => {
  const uploads = new Map(
    Array.from({ length: 6 }, (_, index) => [String(index), Buffer.from([index])] as const),
  );
  const started: string[] = [];
  let settled = 0;
  const failure = vercelFailure('file upload', 400, '{}');
  await assert.rejects(
    uploadDeploymentFiles(
      uploads,
      async (sha, _contents, signal) => {
        started.push(sha);
        if (sha === '0') throw failure;
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        settled += 1;
        throw signal.reason;
      },
      2,
    ),
    (error) => error === failure,
  );
  assert.deepEqual(started, ['0', '1']);
  assert.equal(settled, 1);
});

void test('Vercel failures report the status, code and a redacted message', () => {
  const secret = 'S3cr3t!value-with.punctuation#and spaces 0123456789';
  const leaked = vercelFailure(
    'environment update',
    400,
    JSON.stringify({ error: { code: 'bad_request', message: `Invalid value ${secret}` } }),
  ).message;
  assert.equal(
    leaked,
    'Vercel environment update failed (400, bad_request: Invalid value [redacted] spaces [redacted]).',
  );
  assert.ok(!leaked.includes('S3cr3t'));
  assert.ok(!leaked.includes('0123456789'));

  const reason = vercelFailure(
    'deployment creation',
    400,
    JSON.stringify({
      error: {
        code: 'bad_request',
        message: 'Invalid request: the deployment request body exceeds 10 MiB.',
      },
    }),
  ).message;
  assert.equal(
    reason,
    'Vercel deployment creation failed (400, bad_request: Invalid request: the deployment request body exceeds 10 MiB.).',
  );

  const secretCode = vercelFailure(
    'deployment creation',
    400,
    JSON.stringify({ error: { code: secret, message: secret } }),
  ).message;
  assert.equal(
    secretCode,
    'Vercel deployment creation failed (400, unrecognised: [redacted] spaces [redacted]).',
  );
  assert.ok(!secretCode.includes('S3cr3t'));

  const identifier = vercelFailure(
    'deployment creation',
    400,
    JSON.stringify({
      error: {
        code: 'prj_abcdef123456',
        message:
          'See https://user:secret@example.com/path?token=abcdef0123456789 and prj_abcdef123456',
      },
    }),
  ).message;
  assert.equal(
    identifier,
    'Vercel deployment creation failed (400, unrecognised: See [url] and [id]).',
  );
  assert.ok(!identifier.includes('prj_'));
  assert.ok(!identifier.includes('example.com'));
  assert.ok(!identifier.includes('abcdef0123456789'));

  assert.equal(
    vercelFailure('deployment creation', 400, '').message,
    'Vercel deployment creation failed (400, unrecognised).',
  );
  const raw = vercelFailure('file upload', 400, secret).message;
  assert.equal(raw, 'Vercel file upload failed (400, unrecognised: [redacted] spaces [redacted]).');
  assert.ok(!raw.includes('S3cr3t'));
  assert.ok(!raw.includes('0123456789'));
});
