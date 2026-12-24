import { readTableFile, TableFileError, type ReadLimits, type TableFileData, type TableFileProblem } from './readTableFile.ts';

export type TableFileReply =
  | { readonly data: TableFileData; readonly type: 'done' }
  /** `problem` is null for unexpected errors, which only the console shows. */
  | { readonly problem: TableFileProblem | null; readonly type: 'error' }
  | { readonly share: number; readonly type: 'progress' };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ file: File; limits: ReadLimits }>) => void;
  postMessage(message: TableFileReply, transfer?: Transferable[]): void;
};

scope.onmessage = async ({ data: { file, limits } }) => {
  let shown = 0;
  try {
    const data = await readTableFile(file, limits, (share) => {
      if (share - shown < 0.01) return;
      shown = share;
      scope.postMessage({ share, type: 'progress' });
    });
    scope.postMessage({ data, type: 'done' }, data.columns.map(({ values }) => values.buffer));
  } catch (error) {
    if (!(error instanceof TableFileError)) console.error(error);
    scope.postMessage({ problem: error instanceof TableFileError ? error.problem : null, type: 'error' });
  }
};
