import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import webgpuStreamHandler, {
  config as webgpuStreamConfig,
  createWebgpuServerStreamResponse,
} from '../../api/webgpu-stream.ts';
import {
  WEBGPU_SERVER_STREAM_CHUNK_SIZE_HEADER,
  WEBGPU_SERVER_STREAM_COUNT,
  WEBGPU_SERVER_STREAM_COUNT_HEADER,
  WEBGPU_SERVER_STREAM_PROTOCOL,
  WEBGPU_SERVER_STREAM_PROTOCOL_HEADER,
  WEBGPU_SERVER_STREAM_RECORDS_PER_CHUNK,
} from '../../apps/demo/src/data/webgpuServerStreamProtocol.ts';
const vercelConfig = JSON.parse(await readFile(
  new URL('../../vercel.json', import.meta.url),
  'utf8',
)) as {
  fluid?: boolean;
  functions?: Record<string, {
    maxDuration?: number;
    supportsCancellation?: boolean;
  }>;
};
assert.equal(vercelConfig.fluid, true);
assert.deepEqual(vercelConfig.functions?.['api/webgpu-stream.ts'], {
  maxDuration: 10,
  supportsCancellation: true,
});
assert.deepEqual(webgpuStreamConfig, { useWebApi: true });

const functionSource = await readFile(
  new URL('../../api/webgpu-stream.ts', import.meta.url),
  'utf8',
);
assert.match(
  functionSource,
  /from '\.\.\/apps\/demo\/src\/data\/webgpuServerStreamProtocol\.js';/u,
);

const request = new Request('https://demo.example/api/webgpu-stream?count=1000000000');
const response = webgpuStreamHandler(request);
assert.equal(response.status, 200);
assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
assert.match(response.headers.get('content-type') ?? '', /^application\/json/u);
assert.equal(
  response.headers.get(WEBGPU_SERVER_STREAM_PROTOCOL_HEADER),
  WEBGPU_SERVER_STREAM_PROTOCOL,
);
assert.equal(
  response.headers.get(WEBGPU_SERVER_STREAM_COUNT_HEADER),
  String(WEBGPU_SERVER_STREAM_COUNT),
);
assert.equal(
  response.headers.get(WEBGPU_SERVER_STREAM_CHUNK_SIZE_HEADER),
  String(WEBGPU_SERVER_STREAM_RECORDS_PER_CHUNK),
);
assert.ok(response.body !== null);

const reader = response.body!.getReader();
const decoder = new TextDecoder();
let transportChunkCount = 0;
let json = '';
while (true) {
  const result = await reader.read();
  if (result.done) break;
  transportChunkCount += 1;
  json += decoder.decode(result.value, { stream: true });
}
json += decoder.decode();
assert.ok(transportChunkCount > 3);
const payload = JSON.parse(json) as {
  count: number;
  protocol: string;
  records: readonly Readonly<Record<string, unknown>>[];
};
assert.equal(payload.protocol, WEBGPU_SERVER_STREAM_PROTOCOL);
assert.equal(payload.count, WEBGPU_SERVER_STREAM_COUNT);
assert.equal(payload.records.length, WEBGPU_SERVER_STREAM_COUNT);
assert.equal(payload.records[0]?.id, 'server-000000');
assert.equal(payload.records.at(-1)?.id, `server-${String(
  WEBGPU_SERVER_STREAM_COUNT - 1,
).padStart(6, '0')}`);

const head = createWebgpuServerStreamResponse(
  new Request('https://demo.example/api/webgpu-stream', { method: 'HEAD' }),
);
assert.equal(head.status, 200);
assert.equal(head.body, null);
assert.equal(
  head.headers.get(WEBGPU_SERVER_STREAM_COUNT_HEADER),
  String(WEBGPU_SERVER_STREAM_COUNT),
);

const rejected = createWebgpuServerStreamResponse(
  new Request('https://demo.example/api/webgpu-stream', { method: 'POST' }),
);
assert.equal(rejected.status, 405);
assert.equal(rejected.headers.get('allow'), 'GET, HEAD');

const cancellable = createWebgpuServerStreamResponse(
  new Request('https://demo.example/api/webgpu-stream'),
);
const cancellableReader = cancellable.body!.getReader();
assert.equal((await cancellableReader.read()).done, false);
await cancellableReader.cancel();

console.log('WebGPU server function tests passed');
