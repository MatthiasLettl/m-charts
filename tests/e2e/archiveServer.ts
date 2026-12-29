import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { ZURICH } from '../../apps/demo/src/routes/map/zurich.ts';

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
