import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { openArchive } from '../../apps/demo/src/routes/map/openArchive.ts';
import { ZURICH } from '../../apps/demo/src/routes/map/zurich.ts';

/** Give the small Zurich map the two levels of index used by larger archives.
 * The first tile can be opened even when the remaining directory is offline.
 * https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
 */
export async function mapWithLeaf() {
  const data = await readFile(`apps/demo/public${ZURICH.map.path}`);
  const file = new File([new Uint8Array(data)], 'test.pmtiles');
  const archive = await openArchive(file, 'map', new AbortController().signal);
  const map = archive!.custom!.pmtiles;
  const h = await map.getHeader();
  const [first, ...rest] = await map.cache.getDirectory(map.source, h.rootDirectoryOffset, h.rootDirectoryLength, h);
  function directory(entries: typeof rest) {
    const bytes: number[] = [];
    const add = (n: number) => {
      while (n >= 128) { bytes.push(128 + n % 128); n = Math.floor(n / 128); }
      bytes.push(n);
    };
    add(entries.length);
    entries.forEach(({ tileId }, i) => add(tileId - (entries[i - 1]?.tileId ?? 0)));
    for (const { runLength } of entries) add(runLength);
    for (const { length } of entries) add(length);
    for (const { offset } of entries) add(offset + 1);
    return Buffer.from(bytes);
  }
  const leaf = directory(rest);
  const root = directory([first, { tileId: rest[0].tileId, runLength: 0, offset: 0, length: leaf.length }]);
  // Keep the remaining offsets intact by placing the leaf after the tiles.
  root.copy(data, h.rootDirectoryOffset);
  data.writeBigUInt64LE(BigInt(root.length), 16);
  data.writeBigUInt64LE(BigInt(data.length), 40);
  data.writeBigUInt64LE(BigInt(leaf.length), 48);
  return { data: Buffer.concat([data, leaf]), start: data.length };
}

/** A second origin so Chromium itself enforces CORS on real range responses. */
export async function serveArchives() {
  const archives = new Map<string, Buffer>(await Promise.all(Object.values(ZURICH).map(async ({ path }) =>
    [path, await readFile(`apps/demo/public${path}`)] as const)));
  const requests: string[] = [];
  const cancelled: string[] = [];
  const server = createServer(({ url, headers, method }, response) => {
    const [path, mode] = url!.split('?');
    const data = archives.get(path!);
    requests.push(url!);
    const bytes = /^bytes=(\d+)-(\d+)$/u.exec(headers.range ?? '');
    if (mode !== 'private') response.setHeader('Access-Control-Allow-Origin', '*');
    if (mode !== 'hidden') response.setHeader('Access-Control-Expose-Headers', 'Content-Range, ETag');
    if (mode === 'tilejson') return response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"tilejson":"3.0.0"}');
    if (method !== 'GET' || headers.cookie || headers.referer || !bytes || !data) return response.writeHead(400).end();
    const from = Number(bytes[1]);
    const to = Math.min(Number(bytes[2]), data.length - 1);
    if (mode === 'whole' || mode === 'slow') {
      // Neither a full download nor an obsolete request should keep reading.
      response.on('close', () => cancelled.push(mode));
      if (mode === 'whole') response.writeHead(200).write(data.subarray(0, 512));
      return;
    }
    response.writeHead(206, {
      'Content-Length': to - from + 1,
      'Content-Range': `bytes ${mode === 'wrong' ? from + 1 : from}-${to}/${data.length}`,
      ETag: mode === 'changed' && from ? '"edited"' : '"original"',
    }).end(data.subarray(from, to + 1));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    cancelled, requests,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
