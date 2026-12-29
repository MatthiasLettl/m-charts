import { bytesToHeader, Compression, FileSource, PMTiles, tileIdToZxy, TileType, type Header } from 'pmtiles';

import type { Archive, Bounds } from './archives.ts';
import { RemoteArchive } from './remoteArchive.ts';
import { ZURICH, ZURICH_BOUNDS, type ArchiveKind } from './zurich.ts';

let serial = 0;

const supported = (compression: Compression) => compression === Compression.None || compression === Compression.Gzip;

// https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
function checkHeader(h: Header, size: number) {
  if (h.specVersion !== 3 || !supported(h.internalCompression) || !supported(h.tileCompression)
    || h.minZoom > h.maxZoom || h.maxZoom > 26 || h.minZoom > 22
    || h.minLon < -180 || h.maxLon > 180 || h.minLat < -90 || h.maxLat > 90 || h.minLon >= h.maxLon || h.minLat >= h.maxLat
    || h.rootDirectoryOffset < 127 || h.rootDirectoryLength < 1 || h.rootDirectoryOffset + h.rootDirectoryLength > Math.min(size, 16_384)
    || h.jsonMetadataOffset + h.jsonMetadataLength > size || h.tileDataOffset + (h.tileDataLength ?? 0) > size
    || h.leafDirectoryOffset + (h.leafDirectoryLength ?? 0) > size || h.jsonMetadataLength > 4_000_000) {
    throw new Error('archive');
  }
}

async function sampleTile(pmtiles: PMTiles, h: Header) {
  // A sparse archive may have no tile at the centre of its bounding box.
  const [first] = await pmtiles.cache.getDirectory(pmtiles.source, h.rootDirectoryOffset, h.rootDirectoryLength, h);
  if (!first) throw new Error('archive');
  const result = await pmtiles.getZxy(...tileIdToZxy(first.tileId));
  if (!result?.data.byteLength) throw new Error('archive');
  return result.data;
}

/** Never follow URLs or pass HTML from the metadata to MapLibre. Return null
 * for a readable archive of the wrong kind. */
export async function openArchive(input: File | URL, kind: ArchiveKind, signal: AbortSignal): Promise<Archive | null> {
  signal.throwIfAborted();
  if (input instanceof File && !/\.pmtiles$/iu.test(input.name)) throw new Error('archive');
  const source = input instanceof File ? new FileSource(input) : new RemoteArchive(input, signal);
  const fileSize = () => source instanceof FileSource ? source.file.size : source.size;
  // Neither duplicate file names nor query strings belong in protocol keys.
  // https://pmtiles.io/typedoc/interfaces/Source.html
  const key = `archive-${++serial}`;
  const pmtiles = new PMTiles({
    getKey: () => key,
    async getBytes(offset, length, cancel) {
      const bytes = await source.getBytes(offset, length, cancel);
      if (offset === 0) {
        const header = bytes.data.slice(0, 127);
        if (new TextDecoder().decode(header.slice(0, 8)) !== 'PMTiles\x03') throw new Error('archive');
        checkHeader(bytesToHeader(header), fileSize() ?? Number.MAX_SAFE_INTEGER);
      }
      return bytes;
    },
  });
  const h = await pmtiles.getHeader();
  const bounds: Bounds = [h.minLon, Math.max(h.minLat, -85.051129), h.maxLon, Math.min(h.maxLat, 85.051129)];
  if (bounds[1] >= bounds[3]) throw new Error('archive');
  const vector = h.tileType === TileType.Mvt;
  if (vector !== (kind === 'map')) return null;
  const meta = await pmtiles.getMetadata() as Record<string, unknown>;
  const tile = await sampleTile(pmtiles, h);
  let tileSize = 512;
  if (vector) {
    const layers = meta.vector_layers;
    // Protomaps, unlike OpenMapTiles or Shortbread, classifies roads and places by kind.
    // https://docs.protomaps.com/basemaps/layers
    if (!Array.isArray(layers) || !['roads', 'places', 'water'].every((name) =>
      layers.some((layer) => layer?.id === name && layer.fields?.kind))) return null;
  } else {
    if (![TileType.Jpeg, TileType.Png, TileType.Webp].includes(h.tileType)) return null;
    const encoding = meta.encoding ?? meta.tile_schema;
    const mapterhorn = typeof meta.attribution === 'string' && /\bmapterhorn\b/iu.test(meta.attribution);
    const terrarium = encoding === 'terrarium' || encoding === 'dem/terrarium';
    // Both Mapterhorn products have the same credit. Their imagery is lossy
    // WebP (VP8), whereas terrain preserves the height channels (VP8L).
    // https://mapterhorn.com/data-access/
    // https://developers.google.com/speed/webp/docs/riff_container
    const webp = h.tileType === TileType.Webp ? new TextDecoder().decode(tile.slice(12, 16)) : undefined;
    // An extractor may name just the channels. Never override an explicit encoding.
    const channelsOnly = meta.encoding === undefined && (encoding === undefined || encoding === 'rgb' || encoding === 'rgba');
    if (kind === 'terrain') {
      const lossless = h.tileType === TileType.Png || webp === 'VP8L';
      if (!lossless || !(terrarium || (channelsOnly && mapterhorn))) return null;
    } else if (mapterhorn) {
      // Re-encoded imagery may be JPEG. Neither lossy format can preserve Terrarium heights.
      const lossy = h.tileType === TileType.Jpeg || webp === 'VP8 ';
      if (!channelsOnly || !lossy) return null;
    } else if (terrarium || meta.encoding !== undefined || String(encoding).startsWith('dem/')) return null;
    const image = await createImageBitmap(new Blob([tile]));
    tileSize = image.width;
    const square = tileSize === image.height;
    image.close();
    if (!square || (tileSize !== 256 && tileSize !== 512)) return null;
  }
  const credit = typeof meta.attribution === 'string' ? meta.attribution.replace(/<[^>]*>/gu, '').replaceAll('&copy;', '©').trim() : '';
  const isExample = meta['m-charts:zurich'] === kind && (fileSize() ?? h.tileDataOffset + (h.tileDataLength ?? 0)) === ZURICH[kind].bytes &&
    bounds.every((value, i) => value === ZURICH_BOUNDS[i]);
  const origin = input instanceof File ? { name: input.name } : { name: input.host, url: input };
  return {
    bounds, custom: { credit, ...origin, pmtiles }, maxZoom: h.maxZoom, minZoom: h.minZoom, tileSize, vector,
    ...(isExample && { sample: kind }),
  };
}
