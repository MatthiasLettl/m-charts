import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TileCoord } from '@versatiles/versatiles-rs';
import { VPL } from '@versatiles/versatiles-rs/vpl';
import { FileSource, PMTiles } from 'pmtiles';

import { ZURICH, ZURICH_BOUNDS as bbox, ZURICH_MIN_ZOOM as minZoom, type ArchiveKind } from '../src/routes/map/zurich.ts';

// Protomaps retains the last build of each patch. Mapterhorn and VersaTiles
// update their URLs in place. Review provenance again before changing a digest.
const inputs = {
  map: {
    url: 'https://build.protomaps.com/20260811.pmtiles',
    attribution: 'Protomaps · © OpenStreetMap contributors · https://www.openstreetmap.org/copyright',
    sha256: '7f1655ae65c6b8875c77002ffbf7f048422ea028fe31526e98a338f23b03a3d9',
  },
  aerial: {
    url: 'https://download.versatiles.org/satellite-raster/satellite-raster.versatiles',
    attribution: 'VersaTiles · ©swisstopo · Includes material © (2016-2018) Planet. All rights reserved.',
    sha256: '9b14a0e87e69c97c3a3c29eb473ef8d15032b793901cb0c7a163cddac7afbc57',
  },
  terrain: {
    url: 'https://download.mapterhorn.com/planet.pmtiles',
    attribution: 'Mapterhorn · Kanton Zürich · ©swisstopo · Copernicus WorldDEM-30',
    sha256: '42a36518c9e22a5a13e36c1164bfad55c3b9dc442ae5a141263313cc20157498',
  },
};

const output = process.argv[2] ?? 'public/data';
const cache = '../../node_modules/.cache/m-charts';
const notice = (await readFile('public/zurich-sources.txt', 'utf8')).replaceAll('\r\n', '\n');
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * Read only the few leaf directories covering Zürich. Opening a planet
 * PMTiles with the converter alone can read hundreds of MB of indexes.
 * The PMTiles cache inflates directories. Keep the actual tiles as-is.
 * https://pmtiles.io/typedoc/classes/PMTiles.html
 */
async function extract(kind: 'map' | 'terrain', folder: string, maxZoom: number) {
  const { url } = inputs[kind];
  const archive = new PMTiles(url, undefined, async (bytes) => bytes);
  const suffix = kind === 'map' ? 'pbf.gz' : 'webp';
  for (let z = minZoom; z <= maxZoom; z++) {
    const first = TileCoord.fromGeo(bbox[0], bbox[3], z);
    const last = TileCoord.fromGeo(bbox[2], bbox[1], z);
    for (let x = first.x; x <= last.x; x++) {
      const column = join(folder, String(z), String(x));
      await mkdir(column, { recursive: true });
      await Promise.all(Array.from({ length: last.y - first.y + 1 }, async (_, i) => {
        const y = first.y + i;
        const tile = await archive.getZxy(z, x, y);
        if (!tile) throw new Error(`Missing ${kind} tile ${z}/${x}/${y}.`);
        await writeFile(join(column, `${y}.${suffix}`), new Uint8Array(tile.data));
      }));
    }
  }
  if (kind === 'terrain') return { encoding: 'terrarium', tile_size: 512 };
  const { vector_layers, version } = await new PMTiles(url).getMetadata() as { vector_layers: unknown; version: string };
  return { vector_layers, version };
}

/** https://docs.versatiles.org/guides/download_tiles.html */
async function createArchive(kind: ArchiveKind, folder: string) {
  const { attribution, url } = inputs[kind];
  const { maxZoom } = ZURICH[kind];
  const filename = kind === 'aerial' ? url : join(folder, 'tiles');
  const metadata = kind === 'aerial' ? { tile_size: 512 } : await extract(kind, filename, maxZoom);
  const source = await VPL.fromContainer({ filename })
    .filter({ bbox, levelMin: minZoom, levelMax: maxZoom })
    .metaUpdate({
      attribution, bounds: bbox, center: [8.55, 47.385, 12], name: `Zürich · ${kind}`,
      description: notice, tilejsonUpdate: JSON.stringify({ ...metadata, 'm-charts:zurich': kind }),
      ...(kind === 'terrain' && { schema: 'dem/terrarium' }),
    }).fromPath();
  const path = join(folder, basename(ZURICH[kind].path));
  await source.convertTo(path);
  return readFile(path);
}

async function download(kind: ArchiveKind) {
  for (let attempt = 1; ; attempt++) {
    const folder = await mkdtemp(join(cache, 'zurich-'));
    try {
      return await createArchive(kind, folder);
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(1000 * attempt);
    } finally {
      await rm(folder, { force: true, recursive: true });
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
