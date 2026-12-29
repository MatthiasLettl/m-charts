import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Container } from '@versatiles/container';
import { Compression, FileSource, PMTiles, TileType, zxyToTileId } from 'pmtiles';

import { ZURICH, ZURICH_BOUNDS as bbox, ZURICH_MIN_ZOOM as minZoom, type ArchiveKind } from '../src/routes/map/zurich.ts';

// Protomaps retains the last build of each patch. Mapterhorn and VersaTiles
// update their URLs in place. Review provenance again before changing a digest.
const inputs = {
  map: {
    url: 'https://build.protomaps.com/20260811.pmtiles',
    attribution: 'Protomaps · © OpenStreetMap contributors · https://www.openstreetmap.org/copyright',
    sha256: 'dc9d5528236eec112f6746b9dbc2e8e69597ecec10cdbe1c37fe74ce9eb858f2',
  },
  aerial: {
    url: 'https://download.versatiles.org/satellite-raster/satellite-raster.versatiles',
    attribution: 'VersaTiles · ©swisstopo · Includes material © (2016-2018) Planet. All rights reserved.',
    sha256: '2d471d9aad462c6ebeaf62e486861b4652ce73f715a22fd6bdf940f75e95adbf',
  },
  terrain: {
    url: 'https://download.mapterhorn.com/planet.pmtiles',
    attribution: 'Mapterhorn · Kanton Zürich · ©swisstopo · Copernicus WorldDEM-30',
    sha256: '7b6205466f555aa80ce02bbe455131ebc03a629af618d41a97ea37a0eb33a75a',
  },
};

const output = process.argv[2] ?? 'public/data';
const cache = '../../node_modules/.cache/m-charts';
const notice = (await readFile('public/zurich-sources.txt', 'utf8')).replaceAll('\r\n', '\n');
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

type Tile = { id: number; bytes: Uint8Array };
const center = [8.55, 47.385, 12] as const;

/**
 * PMTiles v3, sections 3–5. These small extracts fit in one root directory.
 * Each tile follows the previous one in Hilbert order, with no duplicates.
 * Leave the directory and JSON uncompressed so builds agree across platforms.
 * https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
 */
function pack(kind: ArchiveKind, tiles: Tile[], fields: object) {
  const { maxZoom } = ZURICH[kind];
  const count = tiles.length;
  const vector = kind === 'map';
  tiles.sort((a, b) => a.id - b.id);

  const root: number[] = [];
  const varint = (value: number) => {
    while (value >= 128) {
      root.push(128 + value % 128);
      value = Math.floor(value / 128);
    }
    root.push(value);
  };
  varint(count);
  tiles.forEach(({ id }, i) => varint(id - (tiles[i - 1]?.id ?? 0)));
  tiles.forEach(() => varint(1)); // One tile per entry.
  tiles.forEach(({ bytes }) => varint(bytes.length));
  tiles.forEach((_, i) => varint(i === 0 ? 1 : 0)); // Offset 0, then contiguous.

  const header = Buffer.alloc(127);
  const metadataOffset = header.length + root.length;
  if (!count || metadataOffset > 16_384) throw new Error('Expected a single PMTiles directory.');
  const metadata = Buffer.from(JSON.stringify({
    name: `Zürich · ${kind}`, description: notice, attribution: inputs[kind].attribution,
    bounds: bbox, center, minzoom: minZoom, maxzoom: maxZoom, 'm-charts:zurich': kind, ...fields,
  }));
  const dataOffset = metadataOffset + metadata.length;
  const dataLength = tiles.reduce((size, tile) => size + tile.bytes.length, 0);
  header.write('PMTiles\x03');
  // Section offsets and lengths (no leaves), then the three tile counts.
  const layout = [header.length, root.length, metadataOffset, metadata.length, dataOffset, 0, dataOffset, dataLength, count, count, count];
  layout.forEach((value, i) => header.writeBigUInt64LE(BigInt(value), 8 + 8 * i));
  header.set([1, Compression.None, vector ? Compression.Gzip : Compression.None, vector ? TileType.Mvt : TileType.Webp, minZoom, maxZoom], 96);
  bbox.forEach((value, i) => header.writeInt32LE(Math.round(value * 1e7), 102 + 4 * i));
  header[118] = center[2];
  header.writeInt32LE(Math.round(center[0] * 1e7), 119);
  header.writeInt32LE(Math.round(center[1] * 1e7), 123);
  return Buffer.concat([header, Buffer.from(root), metadata, ...tiles.map((tile) => tile.bytes)]);
}

// XYZ tile numbers: https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames
function tileAt(lon: number, lat: number, z: number) {
  const scale = 2 ** z;
  return {
    x: Math.floor((lon + 180) / 360 * scale),
    y: Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * scale),
  };
}

async function extract(kind: ArchiveKind) {
  const { url } = inputs[kind];
  // Read only the required indexes and tiles over HTTP. Keep gzip on the MVTs.
  // https://github.com/versatiles-org/node-versatiles-container
  // https://pmtiles.io/typedoc/classes/PMTiles.html
  const images = kind === 'aerial' ? new Container(url) : undefined;
  const archive = images ? undefined : new PMTiles(url, undefined, async (bytes) => bytes);
  const tiles: Tile[] = [];
  try {
    for (let z = minZoom; z <= ZURICH[kind].maxZoom; z++) {
      const first = tileAt(bbox[0], bbox[3], z);
      const last = tileAt(bbox[2], bbox[1], z);
      for (let x = first.x; x <= last.x; x++) {
        const column = await Promise.all(Array.from({ length: last.y - first.y + 1 }, async (_, i) => {
          const y = first.y + i;
          const data = images ? await images.getTileUncompressed(z, x, y) : (await archive!.getZxy(z, x, y))?.data;
          if (!data?.byteLength) throw new Error(`Missing ${kind} tile ${z}/${x}/${y}.`);
          return { id: zxyToTileId(z, x, y), bytes: new Uint8Array(data) };
        }));
        tiles.push(...column);
      }
    }
  } finally {
    await images?.close();
  }
  if (kind === 'aerial') return pack(kind, tiles, { tile_size: 512, tile_schema: 'rgb' });
  if (kind === 'terrain') return pack(kind, tiles, { tile_size: 512, encoding: 'terrarium', tile_schema: 'dem/terrarium' });
  const { vector_layers, version } = await new PMTiles(url).getMetadata() as { vector_layers: unknown; version: string };
  return pack(kind, tiles, { vector_layers, version });
}

async function download(kind: ArchiveKind) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await extract(kind);
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(1000 * attempt);
    }
  }
}

async function readCached(path: string, hash: string) {
  const data = await readFile(path).catch(() => undefined);
  return data && digest(data) === hash ? data : undefined;
}

// A mirror of an approved build can serve the exact bytes even when a
// provider has since replaced its planet file. Never publish an unpinned copy.
async function readMirror(origin: string | undefined, path: string, hash: string) {
  if (!origin) return;
  try {
    const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(20_000) });
    if (response.ok) {
      const data = Buffer.from(await response.arrayBuffer());
      if (digest(data) === hash) return data;
    }
  } catch {
    // Report unavailable and mismatched copies alike.
  }
  console.warn(`No matching mirror copy of ${path}.`);
}

async function extractOrRestore(kind: ArchiveKind) {
  const { path } = ZURICH[kind];
  const { sha256 } = inputs[kind];
  try {
    const data = await download(kind);
    const hash = digest(data);
    if (hash === sha256) return data;
    throw new Error(`${path} changed (${data.length} bytes, ${hash}). Restore a verified copy with M_CHARTS_MAP_ORIGIN or check coverage and licences before updating.`);
  } catch (error) {
    // Only the production build may recover from the last published release.
    // Vercel also sets the production domain on previews.
    // https://vercel.com/docs/environment-variables/system-environment-variables
    const { VERCEL_ENV, VERCEL_PROJECT_PRODUCTION_URL: domain } = process.env;
    if (VERCEL_ENV !== 'production' || !domain) throw error;
    const copy = await readMirror(`https://${domain}`, path, sha256);
    if (!copy) throw error;
    console.warn(`Using the verified copy of ${path} from the previous release.`, error);
    return copy;
  }
}

await mkdir(cache, { recursive: true });
await mkdir(output, { recursive: true });
for (const kind of Object.keys(inputs) as ArchiveKind[]) {
  const { bytes, path } = ZURICH[kind];
  const { sha256 } = inputs[kind];
  const file = basename(path);
  const cached = join(cache, file);
  const saved = await readCached(cached, sha256);
  const data = saved ?? await readCached(join('public/data', file), sha256)
    ?? await readMirror(process.env.M_CHARTS_MAP_ORIGIN, path, sha256) ?? await extractOrRestore(kind);
  if (data.length !== bytes) throw new Error(`Expected ${bytes} bytes in ${file}, got ${data.length}.`);
  const archive = new PMTiles(new FileSource(new File([data], file)));
  const metadata = await archive.getMetadata() as { description?: string };
  if (metadata.description !== notice) throw new Error(`Outdated source notices in ${file}. Regenerate the archives and update the hashes.`);
  if (data !== saved) await writeFile(cached, data);
  await writeFile(join(output, file), data);
  console.log(`Prepared ${file} (${data.length} bytes).`);
}
