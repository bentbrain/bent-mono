import { readdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { join } from "node:path";
import initialLayout from "../app/public-view/initial-layout.json";
import modelManifest from "../public/models/manifest.json";
import { FIXED_MODEL_IDS } from "../app/fixedFittings";

// Build artifacts only. Preserve the source GLBs and the native HA asset format.
const directory = ".cloudflare/output/v1/workers/default/assets/models";
let rawBytes = 0,
  packedBytes = 0;
const modelBuffers = new Map<string, Buffer>();
for (const name of await readdir(directory)) {
  if (!name.endsWith(".glb")) continue;
  const raw = await readFile(join(directory, name)),
    packed = gzipSync(raw, { level: 9 });
  if (!gunzipSync(packed).equals(raw))
    throw Error(`Lossless model verification failed: ${name}`);
  await writeFile(join(directory, name + ".gz"), packed);
  modelBuffers.set(name.slice(0, -4), raw);
  rawBytes += raw.length;
  packedBytes += packed.length;
}

// Also build a single combined gzipped pack for the initial public static models
// (excluding pearl & maree so individual cat fetches and diagnostics stay intact).
const hashes = new Map<string, string>(Object.entries(modelManifest.hashes));
const initialStaticNames = [
  ...new Set([
    ...initialLayout.items.map((item) => item.productId),
    ...FIXED_MODEL_IDS,
  ]),
]
  .filter((name) => modelBuffers.has(name))
  .sort();

const index: Record<string, [number, number, string]> = {};
const bodyChunks: Buffer[] = [];
let offset = 0;
for (const name of initialStaticNames) {
  const buf = modelBuffers.get(name);
  if (!buf) continue;
  index[name] = [offset, buf.byteLength, hashes.get(name) ?? ""];
  bodyChunks.push(buf);
  offset += buf.byteLength;
}
const indexBytes = Buffer.from(JSON.stringify(index), "utf8");
const header = Buffer.alloc(4);
header.writeUInt32LE(indexBytes.byteLength, 0);
const rawPack = Buffer.concat([header, indexBytes, ...bodyChunks]);
const gzPack = gzipSync(rawPack, { level: 9 });
if (!gunzipSync(gzPack).equals(rawPack)) {
  throw Error("Lossless public model pack verification failed");
}
await writeFile(join(directory, "public-pack.bin.gz"), gzPack);

console.log(
  `Verified lossless model transport: ${rawBytes} → ${packedBytes} bytes (public pack: ${initialStaticNames.length} models, ${gzPack.byteLength} bytes)`,
);
