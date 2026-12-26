/** What a table is read from: a file, the bytes of a running response, or the address of a file on a server. */
export type TableInput = Blob | ReadableStream<Uint8Array> | URL;

export interface ByteSource {
  /** Null until a stream ends. */
  readonly size: number | null;
  /** The size if it is known, or what a server said about it, which can be wrong. */
  readonly expectedSize: number | null;
  /** Waits for the bytes. There are fewer at the end, which `isLast` tells. */
  slice(from: number, to: number): Promise<{ readonly bytes: Blob | Uint8Array; readonly isLast: boolean }>;
  /** Nobody asks for bytes before this place again. */
  release(before: number): void;
  close(): void;
  toBlob(): Promise<Blob>;
}

export function createBlobSource(blob: Blob): ByteSource {
  return {
    close: () => undefined,
    expectedSize: blob.size,
    release: () => undefined,
    size: blob.size,
    slice: (from, to) => Promise.resolve({ bytes: blob.slice(from, to), isLast: to >= blob.size }),
    toBlob: () => Promise.resolve(blob),
  };
}

/** Keeps the bytes that arrived until they are released. */
export function createStreamSource(stream: ReadableStream<Uint8Array>, expectedSize: number | null): ByteSource {
  const reader = stream.getReader();
  let chunks: { readonly bytes: Uint8Array; readonly start: number }[] = [];
  let [end, isDone] = [0, false];
  let pulling: Promise<void> | null = null;
  const pull = () => {
    pulling ??= reader.read().then(({ done, value }) => {
      if (done) isDone = true;
      else if (value.length > 0) {
        chunks.push({ bytes: value, start: end });
        end += value.length;
      }
    }).finally(() => { pulling = null; });
    return pulling;
  };
  return {
    close: () => void reader.cancel().catch(() => undefined),
    expectedSize,
    release(before) { chunks = chunks.filter(({ bytes, start }) => start + bytes.length > before); },
    get size() { return isDone ? end : null; },
    async slice(from, to) {
      while (!isDone && end < to) await pull();
      const last = Math.max(from, Math.min(to, end));
      const result = new Uint8Array(last - from);
      for (const { bytes, start } of chunks) {
        if (start >= last || start + bytes.length <= from) continue;
        result.set(bytes.subarray(Math.max(0, from - start), last - start), Math.max(0, start - from));
      }
      return { bytes: result, isLast: isDone && to >= end };
    },
    async toBlob() {
      while (!isDone) await pull();
      return new Blob(chunks.map(({ bytes }) => bytes as Uint8Array<ArrayBuffer>));
    },
  };
}

/** The same text in the encoding that the reader knows. */
export function transcode(stream: ReadableStream<Uint8Array>, encoding: string): ReadableStream<Uint8Array> {
  return stream.pipeThrough(new TextDecoderStream(encoding) as unknown as TransformStream<Uint8Array, string>)
    .pipeThrough(new TextEncoderStream() as unknown as TransformStream<string, Uint8Array>);
}

/** Everything from the start of a source, also what somebody looked at before. */
export function streamSource(source: ByteSource): ReadableStream<Uint8Array> {
  let from = 0;
  return new ReadableStream({
    cancel: () => source.close(),
    async pull(controller) {
      const { bytes, isLast } = await source.slice(from, from + 1_048_576);
      const part = bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes;
      from += part.length;
      source.release(from);
      if (part.length > 0) controller.enqueue(part);
      if (isLast) controller.close();
    },
  });
}

interface Piece { readonly bytes: Uint8Array | null; readonly error: string | null }

/** Lets a worker read a stream piece by piece. Safari can hand over streams themselves only since version 27. */
export function sendStream(stream: ReadableStream<Uint8Array>): { readonly port: MessagePort; stop(): void } {
  const { port1, port2 } = new MessageChannel();
  const reader = stream.getReader();
  port1.onmessage = async () => {
    const piece: Piece = await reader.read().then(({ value }) => ({ bytes: value ?? null, error: null }), (error: unknown) => ({ bytes: null, error: String(error) }));
    port1.postMessage(piece);
  };
  return {
    port: port2,
    stop() {
      port1.close();
      reader.cancel().catch(() => undefined);
    },
  };
}

export function receiveStream(port: MessagePort): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull: (controller) => new Promise<void>((resolve) => {
      port.onmessage = ({ data: { bytes, error } }: MessageEvent<Piece>) => {
        if (error !== null) controller.error(new Error(error));
        else if (bytes === null) controller.close();
        else controller.enqueue(bytes);
        resolve();
      };
      port.postMessage(null);
    }),
  });
}
