import type { RangeResponse } from 'pmtiles';

import { ArchiveError } from './archives.ts';

/** Never read past the requested range, even if a server omits Content-Length. */
async function readRange(response: Response, length: number, expected: number) {
  if (!response.body || Number(response.headers.get('Content-Length')) > length) throw new ArchiveError('range');
  const reader = response.body.getReader();
  const data = new Uint8Array(length);
  let used = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (used + value.length > length) throw new ArchiveError('range');
    data.set(value, used);
    used += value.length;
  }
  if (expected && used !== expected) throw new ArchiveError('range');
  return used === length ? data.buffer : data.buffer.slice(0, used);
}

/** A PMTiles source for a URL explicitly opened by the visitor. Content-Range
 * and ETag are only visible across origins if the server exposes them.
 * https://docs.protomaps.com/pmtiles/cloud-storage
 * https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Range
 */
export class RemoteArchive {
  readonly url: URL;
  readonly opening: AbortSignal;
  size?: number;
  // Keep the opened version even when a retry rebuilds the directory cache.
  private etag?: string;

  constructor(url: URL, opening: AbortSignal) {
    this.url = url;
    this.opening = opening;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
    // A corrupt directory entry must not turn a single tile request into a planet download.
    if (!Number.isSafeInteger(offset + length) || offset < 0 || length < 1 || length > 16 * 1024 * 1024) throw new Error('archive');
    const end = offset + length - 1;
    const stop = new AbortController();
    const request = AbortSignal.any([this.opening, ...(signal ? [signal] : []), stop.signal, AbortSignal.timeout(30_000)]);
    try {
      const response = await fetch(this.url, {
        // Avoid mixing browser-cached ranges with a new version on reopen.
        cache: 'no-store', credentials: 'omit', headers: { Range: `bytes=${offset}-${end}` },
        referrerPolicy: 'no-referrer', signal: request,
      });
      const range = response.headers.get('Content-Range');
      const tag = response.headers.get('ETag');
      const version = tag && !tag.startsWith('W/') ? tag : undefined;
      if (response.status === 416) throw new ArchiveError(offset ? 'changed' : 'range');
      if (!response.ok) throw new ArchiveError('unavailable');
      // TileJSON and download pages describe a file but cannot supply its bytes.
      if (!offset && /^(text\/html|application\/json)\b/iu.test(response.headers.get('Content-Type') ?? '')) {
        throw new ArchiveError('document');
      }
      if (response.status !== 206) throw new ArchiveError('range');
      if (this.etag && version && this.etag !== version) throw new ArchiveError('changed');
      this.etag ??= version;
      // The first request asks for 16 KiB even for smaller extracts.
      let expected = offset ? length : 0;
      if (range !== null) {
        const parts = /^bytes (\d+)-(\d+)\/(\d+|\*)$/iu.exec(range);
        if (!parts || Number(parts[1]) !== offset) throw new ArchiveError('range');
        if (parts[3] !== '*') {
          const size = Number(parts[3]);
          if (!Number.isSafeInteger(size) || size <= offset) throw new ArchiveError('range');
          if (this.size !== undefined && size !== this.size) throw new ArchiveError('changed');
          this.size = size;
        }
        expected = offset ? length : Math.min(this.size ?? Number(parts[2]) + 1, length);
        if (Number(parts[2]) !== offset + expected - 1) throw new ArchiveError('range');
      }
      return { data: await readRange(response, length, expected), etag: version };
    } catch (error) {
      stop.abort();
      signal?.throwIfAborted();
      this.opening.throwIfAborted();
      if (error instanceof ArchiveError) throw error;
      // Fetch does not distinguish an unreachable host from a CORS failure.
      throw new ArchiveError('network');
    }
  }
}
