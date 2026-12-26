export const WEBGPU_SERVER_STREAM_ENDPOINT = '/api/webgpu-stream';
export const WEBGPU_SERVER_STREAM_PROTOCOL = 'm-charts-webgpu-record-stream-v1';
export const WEBGPU_SERVER_STREAM_COUNT = 5_000;
export const WEBGPU_SERVER_STREAM_RECORDS_PER_CHUNK = 500;
export const WEBGPU_SERVER_STREAM_BATCH_SIZE = 1_000;
export const WEBGPU_SERVER_STREAM_PROTOCOL_HEADER = 'x-m-charts-stream-protocol';
export const WEBGPU_SERVER_STREAM_COUNT_HEADER = 'x-m-charts-record-count';
export const WEBGPU_SERVER_STREAM_CHUNK_SIZE_HEADER =
  'x-m-charts-records-per-chunk';

export const WEBGPU_SERVER_STREAM_TIMESTAMP_ORIGIN_NS =
  1_717_200_000_000_000_000n;
export const WEBGPU_SERVER_STREAM_TIMESTAMP_STEP_NS = 250_000_000n;

export interface WebgpuServerStreamRecord {
  accepted: boolean;
  color: string;
  id: string;
  opacity: number;
  phase: 'cooldown' | 'idle' | 'ramp' | 'steady';
  rotation: number;
  shape: 'arrow' | 'circle' | 'pin' | 'rectangle' | 'triangle';
  signalValue: number;
  size: number;
  timestampNs: string;
}
