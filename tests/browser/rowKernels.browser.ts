import {
  countLinesAside, createLineCounter, createRowCounter, createRowPacker, createRowPainter, createRowRunner, KERNEL_ROWS, writeRows, type LineCounter, type LineCounting,
  type RowCounting, type RowKernel, type RowPacker, type RowPaint, type RowWriting,
} from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

/**
 * Runs kernels over the same rows in shared and in ordinary memory. Only the
 * shared ones can use all cores.
 */
export async function compareThreads(rowCount: number, rounds = 5) {
  const words = Math.ceil(rowCount / 32);
  const create = (buffer: (bytes: number) => ArrayBufferLike) => {
    const x = new Float32Array(buffer(rowCount * 4));
    const y = new Float64Array(buffer(rowCount * 8));
    const codes = new Uint8Array(buffer(rowCount));
    for (let row = 0; row < rowCount; row += 1) {
      x[row] = Math.imul(row, 0x9e3779b1) >>> 8;
      y[row] = Math.imul(row, 0x85ebca6b) >>> 7;
      codes[row] = Math.imul(row, 0x27d4eb2f) >>> 27;
    }
    x[5] = NaN;
    const colors = new Uint32Array(buffer(rowCount * 4));
    for (let row = 0; row < rowCount; row += 1) colors[row] = Math.imul(row, 0x9e3779b1);
    return { codes, colors, x, y };
  };
  const plain = create((bytes) => new ArrayBuffer(bytes));
  const shared = create((bytes) => new SharedArrayBuffer(bytes));
  // Some blocks have no marked row at all.
  const mask = Uint32Array.from({ length: words }, (_, word) => word * 32 / KERNEL_ROWS % 5 >= 4 ? 0 : Math.imul(word + 1, 0x9e3779b1));
  if (rowCount % 32 > 0) mask[words - 1]! &= 2 ** (rowCount % 32) - 1;
  const kernels: Record<string, (columns: typeof plain) => RowKernel> = {
    combined: ({ codes, x, y }) => ({ args: [
      { arg: { mask, op: 'mask' }, op: 'measure', values: x },
      { args: [{ marks: Uint8Array.from({ length: 256 }, (_, code) => code % 3 & 1), op: 'codes', values: codes }, { max: 9e6, min: 0, op: 'range', values: y }], op: 'or' },
    ], op: 'and' }),
    range: ({ x }) => ({ max: 9e6, min: 1e5, op: 'range', values: x }),
  };
  const paints = ({ codes, x }: typeof plain): RowPaint[] => [
    { op: 'ramp', ramp: { isClamped: true, span: 1.6e7, start: 0, to: { colors: [0x102030ff, 0xffee00ff] } }, rows: { op: 'all' }, values: x },
    { op: 'codes', palette: new Uint32Array(256).fill(0x123456ff), rows: { max: 5e6, min: 0, op: 'range', values: x }, values: codes },
  ];
  const time = (run: () => void) => {
    let best = Infinity;
    for (let round = 0; round < rounds; round += 1) {
      const startedAt = performance.now();
      run();
      best = Math.min(best, performance.now() - startedAt);
    }
    return Number(best.toFixed(2));
  };
  const isSame = (left: Int32Array | Uint32Array, right: Int32Array | Uint32Array) => left.every((value, index) => value === right[index]);

  // The first job with shared columns starts the workers.
  createRowRunner(kernels.range!(shared))!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const result: Record<string, { isSame: boolean; oneThreadMs: number; threadsMs: number }> = {};
  for (const [name, create] of Object.entries(kernels)) {
    const [one, all] = [new Uint32Array(words), new Uint32Array(words)];
    const [oneRunner, allRunner] = [createRowRunner(create(plain))!, createRowRunner(create(shared))!];
    // From a later row on, too.
    oneRunner.run(KERNEL_ROWS, rowCount, one);
    allRunner.run(KERNEL_ROWS, rowCount, all);
    const isPart = isSame(one, all);
    const [oneResult, allResult] = [oneRunner.run(0, rowCount, one), allRunner.run(0, rowCount, all)];
    result[name] = {
      isSame: isPart && isSame(one, all) && JSON.stringify(oneResult) === JSON.stringify(allResult),
      oneThreadMs: time(() => oneRunner.run(0, rowCount, one)), threadsMs: time(() => allRunner.run(0, rowCount, all)),
    };
  }
  const [one, all] = [new Uint32Array(rowCount), new Uint32Array(rowCount)];
  const [onePainter, allPainter] = [createRowPainter({ base: 1, paints: paints(plain) })!, createRowPainter({ base: 1, paints: paints(shared) })!];
  result.paint = {
    isSame: true,
    oneThreadMs: time(() => onePainter.paint(0, rowCount, one)), threadsMs: time(() => allPainter.paint(0, rowCount, all)),
  };
  result.paint.isSame = isSame(one, all);
  const [onePacker, allPacker] = [plain, shared].map(({ y }) => createRowPacker({ offset: 0.5, origin: 0, scale: 1e-3, values: y })!) as [RowPacker, RowPacker];
  result.pack = {
    isSame: onePacker.pack(0, rowCount, one) === allPacker.pack(0, rowCount, all) && isSame(one, all),
    oneThreadMs: time(() => onePacker.pack(0, rowCount, one)), threadsMs: time(() => allPacker.pack(0, rowCount, all)),
  };
  const [oneCounter, allCounter] = [createLineCounter()!, createLineCounter()!];
  const side = 700;
  const lineKinds = ['lines', 'coloredLines', 'paintedLines'] as const;
  const createLines = (name: (typeof lineKinds)[number], columns: typeof plain): LineCounting => ({
    a: { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 4e-5, values: columns.x },
    b: { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 2e-5, values: columns.y },
    ...(name === 'lines' ? {} : { colors: { shift: 0, values: name === 'coloredLines' ? columns.colors : { base: 1, paints: paints(columns) } } }),
    rows: { mask, op: 'mask' }, width: side,
  });
  const counted = new Map<string, Int32Array>();
  for (const name of lineKinds) {
    const count = (counter: LineCounter, columns: typeof plain) => {
      const table = counter.clear(side * side, name === 'lines' ? 1 : 4);
      const add = counter.prepare(createLines(name, columns))!;
      add(0, KERNEL_ROWS);
      add(KERNEL_ROWS, rowCount);
      counter.finish();
      return table;
    };
    result[name] = {
      isSame: isSame(count(oneCounter, plain), count(allCounter, shared)),
      oneThreadMs: time(() => count(oneCounter, plain)), threadsMs: time(() => count(allCounter, shared)),
    };
    counted.set(name, count(oneCounter, plain).slice());
  }

  // The workers count these alone. The last ones share their colors, for all rows or for a part of them at a time.
  const painting = { base: 1, paints: paints(shared) };
  const out = new Uint32Array(new SharedArrayBuffer(rowCount * 4) as unknown as ArrayBuffer);
  for (const [title, names, paint, stageRows] of [
    ['aside', lineKinds], ['asideWithColors', ['paintedLines', 'lines', 'paintedLines'], { out, painting }],
    ['asideInStages', ['paintedLines', 'coloredLines', 'paintedLines'], { painting, rows: { mask, op: 'mask' } }, KERNEL_ROWS * 40],
  ] as const) {
    const countAside = () => countLinesAside(names.map((name) => {
      const lines = createLines(name, shared);
      return {
        length: side * side * (name === 'lines' ? 1 : 4),
        lines: name === 'paintedLines' ? { ...lines, colors: { shift: 0, values: painting } } : lines,
      };
    }), rowCount, paint, stageRows)!;
    // Some that still run when the next ones start.
    const cancelled = countAside();
    await new Promise((resolve) => setTimeout(resolve, 10));
    for (const table of cancelled) table.cancel();
    const startedAt = performance.now();
    const tables = countAside();
    await Promise.all(tables.map(({ settled }) => settled));
    result[title] = {
      isSame: tables.every(({ state, table }, index) => state === 'done' && isSame(table, counted.get(names[index]!)!)),
      oneThreadMs: 0, threadsMs: Number((performance.now() - startedAt).toFixed(2)),
    };
  }

  const count = ({ codes, x, y }: typeof plain): RowCounting => ({
    cells: { starts: Float64Array.from({ length: 65 }, (_, cell) => cell * 2 ** 18), values: x },
    classes: { base: 0, count: 256, paints: [{ op: 'codes', palette: Uint32Array.from({ length: 256 }, (_, code) => code), rows: { op: 'all' }, values: codes }] },
    marked: { max: 5e6, min: 0, op: 'range', values: y }, rows: { mask, op: 'mask' },
  });
  const [oneRowCounter, allRowCounter] = [createRowCounter(count(plain))!, createRowCounter(count(shared))!];
  const toText = ({ counts, firstRows, firstValues, marked }: ReturnType<typeof oneRowCounter.count>) => JSON.stringify([counts, firstRows, firstValues, marked]);
  result.count = {
    isSame: toText(oneRowCounter.count(0, rowCount)) === toText(allRowCounter.count(0, rowCount)),
    oneThreadMs: time(() => oneRowCounter.count(0, rowCount)), threadsMs: time(() => allRowCounter.count(0, rowCount)),
  };

  const calculate = ({ x, y }: typeof plain): RowWriting => ({
    number: { numbers: [{ op: 'column', values: x }, { op: 'column', values: y }], op: 'divide' }, rows: { mask, op: 'mask' },
  });
  const [oneNumbers, allNumbers] = [new Float64Array(rowCount), new Float64Array(new SharedArrayBuffer(rowCount * 8))];
  const times = {
    oneThreadMs: time(() => writeRows(calculate(plain), rowCount, oneNumbers)), threadsMs: time(() => writeRows(calculate(shared), rowCount, allNumbers)),
  };
  const [oneCodes, allCodes] = [new Uint8Array(rowCount), new Uint8Array(rowCount)];
  const encode = ({ codes }: typeof plain): RowWriting => ({ codes: Uint8Array, number: { op: 'column', values: codes }, rows: { op: 'all' } });
  const counts = [writeRows(encode(plain), rowCount, oneCodes)!.count, writeRows(encode(shared), rowCount, allCodes)!.count];
  result.numbers = {
    isSame: oneNumbers.every((value, row) => Object.is(value, allNumbers[row])) && counts.every((count) => count === rowCount) &&
      oneCodes.every((code, row) => code === allCodes[row] && code === plain.codes[row]),
    ...times,
  };
  return result;
}
