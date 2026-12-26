/** Writes small Parquet files for the tests, as https://parquet.apache.org/docs/file-format/ describes them. */
export type ParquetType = 'boolean' | 'date' | 'double' | 'int32' | 'int64' | 'milliseconds' | 'microseconds' | 'text';
export interface ParquetColumn {
  readonly name: string;
  readonly type: ParquetType;
  /** Days for `date`, bigints for 64 bits, null for a missing value. */
  readonly values: readonly (bigint | boolean | number | string | null)[];
  /** Whether texts are kept once. */
  readonly usesDictionary?: boolean;
}
export interface ParquetOptions { readonly groupRows?: number; readonly pageRows?: number; readonly usesSnappy?: boolean }

const PHYSICAL = { boolean: 0, date: 1, double: 5, int32: 1, int64: 2, microseconds: 2, milliseconds: 2, text: 6 } as const;
const CONVERTED: Partial<Record<ParquetType, number>> = { date: 6, microseconds: 10, milliseconds: 9, text: 0 };
const [PLAIN, RLE, DICTIONARY] = [0, 3, 8];

/** The compact protocol of Thrift. */
type Field = readonly [id: number, type: 'binary' | 'i32' | 'i64' | 'struct', value: unknown] | readonly [id: number, type: 'list', of: 'binary' | 'i32' | 'struct', value: readonly unknown[]];
const TYPES = { binary: 8, i32: 5, i64: 6, list: 9, struct: 12 } as const;
const varint = (value: bigint | number): number[] => {
  const bytes: number[] = [];
  let rest = BigInt(value);
  for (; rest >= 128n; rest >>= 7n) bytes.push(Number(rest & 127n) | 128);
  return [...bytes, Number(rest)];
};
const encodeValue = (type: keyof typeof TYPES, value: unknown): number[] => {
  if (type === 'struct') return encodeStruct(value as readonly Field[]);
  if (type === 'binary') return [...varint(Buffer.byteLength(value as string)), ...Buffer.from(value as string)];
  return varint(BigInt(value as number) * 2n);
};
const encodeStruct = (fields: readonly Field[]): number[] => {
  let last = 0;
  const bytes = fields.flatMap(([id, type, ...rest]) => {
    const head = (id - last) << 4 | TYPES[type];
    last = id;
    if (type !== 'list') return [head, ...encodeValue(type, rest[0])];
    const [of, values] = rest as [keyof typeof TYPES, readonly unknown[]];
    const size = values.length < 15 ? [values.length << 4 | TYPES[of]] : [0xf0 | TYPES[of], ...varint(values.length)];
    return [head, ...size, ...values.flatMap((value) => encodeValue(of, value))];
  });
  return [...bytes, 0];
};

/** Numbers of a few bits each, in one run. */
function packBits(values: ArrayLike<number>, width: number): Buffer {
  const groups = Math.ceil(values.length / 8);
  const bytes = Buffer.alloc(groups * width);
  for (let index = 0; index < values.length; index += 1) {
    for (let bit = 0; bit < width; bit += 1) if (values[index]! >> bit & 1) bytes[(index * width + bit) >> 3]! |= 1 << ((index * width + bit) & 7);
  }
  return Buffer.concat([Buffer.from(varint(groups * 2 + 1)), bytes]);
}

function writePlain(type: ParquetType, values: ParquetColumn['values']): Buffer {
  if (type === 'boolean') return packBits(values.map(Number), 1).subarray(varint(Math.ceil(values.length / 8) * 2 + 1).length);
  if (type === 'text') {
    return Buffer.concat(values.flatMap((value) => {
      const text = Buffer.from(value as string);
      const size = Buffer.alloc(4);
      size.writeUInt32LE(text.length);
      return [size, text];
    }));
  }
  const physical = PHYSICAL[type];
  const array = physical === 5 ? Float64Array.from(values as number[]) : physical === 2 ? BigInt64Array.from(values as bigint[]) : Int32Array.from(values as number[]);
  return Buffer.from(array.buffer);
}

/** https://github.com/google/snappy/blob/main/format_description.txt */
function compress(input: Buffer): Buffer {
  const output = Buffer.alloc(input.length * 2 + 16);
  let at = 0;
  for (const byte of varint(input.length)) output[at++] = byte;
  const places = new Int32Array(1 << 14).fill(-1);
  let literal = 0;
  const addLiteral = (end: number) => {
    for (; literal < end; literal += Math.min(65_536, end - literal)) {
      const length = Math.min(65_536, end - literal);
      if (length <= 60) output[at++] = (length - 1) << 2;
      else {
        output[at++] = 61 << 2;
        output.writeUInt16LE(length - 1, at);
        at += 2;
      }
      input.copy(output, at, literal, literal + length);
      at += length;
    }
  };
  for (let index = 0; index + 4 <= input.length;) {
    const word = input.readUInt32LE(index);
    const slot = Math.imul(word, 0x1e35a7bd) >>> 18;
    const place = places[slot]!;
    places[slot] = index;
    if (place < 0 || index - place > 65_535 || input.readUInt32LE(place) !== word) {
      index += 1;
      continue;
    }
    addLiteral(index);
    let length = 4;
    while (length < 64 && index + length < input.length && input[place + length] === input[index + length]) length += 1;
    output[at++] = (length - 1) << 2 | 2;
    output.writeUInt16LE(index - place, at);
    at += 2;
    index += length;
    literal = index;
  }
  addLiteral(input.length);
  return output.subarray(0, at);
}

export function writeParquet(columns: readonly ParquetColumn[], { groupRows = 1000, pageRows = 1000, usesSnappy = false }: ParquetOptions = {}): Uint8Array<ArrayBuffer> {
  const parts: Buffer[] = [Buffer.from('PAR1')];
  let offset = 4;
  const add = (part: Buffer) => {
    parts.push(part);
    offset += part.length;
  };
  const rowCount = columns[0]?.values.length ?? 0;
  const groups: Field[][] = [];
  for (let start = 0; start < rowCount; start += groupRows) {
    const end = Math.min(rowCount, start + groupRows);
    const chunks = columns.map(({ name, type, usesDictionary, values }): Field[] => {
      const from = offset;
      let size = 0;
      const addPage = (kind: number, content: Buffer, header: Field) => {
        const body = usesSnappy ? compress(content) : content;
        const head = Buffer.from(encodeStruct([[1, 'i32', kind], [2, 'i32', content.length], [3, 'i32', body.length], header]));
        size += head.length + content.length;
        add(head);
        add(body);
      };
      const codes = new Map<unknown, number>();
      if (usesDictionary === true) {
        for (const value of values.slice(start, end)) if (value !== null && !codes.has(value)) codes.set(value, codes.size);
        addPage(2, writePlain(type, [...codes.keys()] as string[]), [7, 'struct', [[1, 'i32', codes.size], [2, 'i32', PLAIN]]]);
      }
      const dataOffset = offset;
      for (let row = start; row < end; row += pageRows) {
        const page = values.slice(row, Math.min(end, row + pageRows));
        const levels = packBits(page.map((value) => Number(value !== null)), 1);
        const levelSize = Buffer.alloc(4);
        levelSize.writeUInt32LE(levels.length);
        const known = page.filter((value) => value !== null);
        const width = Math.max(1, Math.ceil(Math.log2(codes.size)));
        const content = usesDictionary === true ? Buffer.concat([Buffer.of(width), packBits(known.map((value) => codes.get(value)!), width)]) : writePlain(type, known);
        addPage(0, Buffer.concat([levelSize, levels, content]), [5, 'struct', [
          [1, 'i32', page.length], [2, 'i32', usesDictionary === true ? DICTIONARY : PLAIN], [3, 'i32', RLE], [4, 'i32', RLE],
        ]]);
      }
      return [[2, 'i64', from], [3, 'struct', [
        [1, 'i32', PHYSICAL[type]], [2, 'list', 'i32', [PLAIN, RLE, DICTIONARY]], [3, 'list', 'binary', [name]], [4, 'i32', Number(usesSnappy)],
        [5, 'i64', end - start], [6, 'i64', size], [7, 'i64', offset - from], [9, 'i64', dataOffset],
        ...(usesDictionary === true ? [[11, 'i64', from] as const] : []),
      ]]];
    });
    groups.push([[1, 'list', 'struct', chunks], [2, 'i64', 0], [3, 'i64', end - start]]);
  }
  const schema = columns.map(({ name, type }): Field[] => [
    [1, 'i32', PHYSICAL[type]], [3, 'i32', 1], [4, 'binary', name], ...(CONVERTED[type] === undefined ? [] : [[6, 'i32', CONVERTED[type]] as const]),
  ]);
  const footer = Buffer.from(encodeStruct([
    [1, 'i32', 1], [2, 'list', 'struct', [[[4, 'binary', 'schema'], [5, 'i32', columns.length]], ...schema]], [3, 'i64', rowCount], [4, 'list', 'struct', groups],
  ]));
  add(footer);
  const end = Buffer.alloc(8);
  end.writeUInt32LE(footer.length);
  end.write('PAR1', 4);
  add(end);
  return new Uint8Array(Buffer.concat(parts));
}
