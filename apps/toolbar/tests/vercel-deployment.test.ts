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

  await assert.rejects(
    uploadDeploymentFiles(uploads, () => Promise.reject(vercelFailure(400, '{}'))),
    /Vercel release API failed \(400, unknown\)\./,
  );
  assert.throws(() =>
    prepareDeploymentFiles([
      { file: 'same', contents: asset(1) },
      { file: 'same', contents: asset(2) },
    ]),
  );
});

void test('Vercel failures report the error code and a redacted message', () => {
  assert.equal(
    vercelFailure(
      400,
      JSON.stringify({
        error: {
          code: 'bad_request',
          message:
            'Invalid request for prj_AbC123 at https://example.vercel.app/x on toolbar.example.com with token abcdefghijklmnopqrstuvwxyz0123',
        },
      }),
    ).message,
    'Vercel release API failed (400, bad_request): Invalid request for [id] at [url] on [host] with token [redacted]',
  );
  assert.equal(
    vercelFailure(413, 'Request Entity Too Large').message,
    'Vercel release API failed (413, unknown).',
  );
  assert.equal(
    vercelFailure(400, JSON.stringify({ error: { code: 'not a code!', message: '\u0000' } }))
      .message,
    'Vercel release API failed (400, unknown).',
  );
  assert.ok(
    vercelFailure(400, JSON.stringify({ error: { message: 'x '.repeat(500) } })).message.length <
      260,
  );
});
