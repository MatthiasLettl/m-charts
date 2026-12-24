import { crc32, deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';

/** One color. In tiles with heights, this one is the level of the sea. */
function createPng(size: number, [red, green, blue]: readonly [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length, 0);
    frame.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8);
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([red, green, blue]))]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => line)))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const TILE = createPng(256, [128, 0, 0]);
const createStyle = (dark: boolean) => ({
  layers: [
    { id: 'background', paint: { 'background-color': dark ? '#18181b' : '#e4e4e7' }, type: 'background' },
    // MapLibre names only the sources that a layer uses.
    { id: 'land', source: 'land', type: 'fill' },
    // Stays above satellite pictures, like the names of the real styles.
    { id: 'label-place-city', source: 'land', type: 'circle' },
  ],
  sources: { land: { attribution: '© OpenStreetMap contributors', data: { features: [], type: 'FeatureCollection' }, type: 'geojson' } },
  version: 8,
});

/** Answers for the map services, so that no test needs the network. Returns the addresses that the page asked for. */
export async function answerMapTiles(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(/^https:\/\/tiles\.(?:openfreemap|versatiles)\.org\//u, (route) => {
    const url = route.request().url();
    asked.push(url);
    const headers = { 'access-control-allow-origin': '*' };
    return url.includes('/styles/')
      ? route.fulfill({ headers, json: createStyle(url.includes('dark')) })
      : route.fulfill({ body: TILE, contentType: 'image/png', headers });
  });
  return asked;
}
