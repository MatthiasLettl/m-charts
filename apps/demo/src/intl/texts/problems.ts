import { createTexts } from '../createTexts.ts';

/** Why a chart does not show its rows. The first ones come from the library. */
export const problemsGerman = {
  'WebGL2 is unavailable in this browser. Use a browser or device with WebGL2 enabled.':
    'WebGL2 ist in diesem Browser nicht verfügbar. Nutze einen Browser oder ein Gerät mit WebGL2.',
  'WebGPU is unavailable in this browser or device. Use a secure context and a browser with WebGPU enabled.':
    'WebGPU ist in diesem Browser oder auf diesem Gerät nicht verfügbar. Nutze eine sichere Verbindung und einen Browser mit WebGPU.',
  'WebGPU is unavailable in this browser or device. Use a secure context and a browser with WebGPU enabled. No GPU adapter was returned.':
    'WebGPU ist in diesem Browser oder auf diesem Gerät nicht verfügbar. Der Browser nennt keine Grafikkarte dafür.',
  'The memory of the graphics card is not enough for this chart.': 'Der Speicher der Grafikkarte reicht für dieses Diagramm nicht.',
  'The graphics card was lost several times before the chart was drawn. Its memory may not be enough.':
    'Die Grafikkarte ist mehrmals ausgefallen, bevor das Diagramm gezeichnet war. Vielleicht reicht ihr Speicher nicht.',
  'Neither WebGPU nor WebGL2 could start the chart.': 'Weder mit WebGPU noch mit WebGL2 konnte das Diagramm starten.',

  'WebGL2 is unavailable in this browser.': 'WebGL2 ist in diesem Browser nicht verfügbar.',
  'This device cannot draw {$count :number} rows with WebGPU. Choose a smaller dataset.':
    'Dieses Gerät kann mit WebGPU keine {$count :number} Zeilen zeichnen. Wähle einen kleineren Datensatz.',
  'This device supports up to {$count :number} rows per WebGL2 texture. Choose a smaller dataset or use WebGPU.':
    'Dieses Gerät schafft mit WebGL2 höchstens {$count :number} Zeilen. Wähle einen kleineren Datensatz oder nutze WebGPU.',
  'This device does not have the memory for so many rows. Choose a smaller dataset.':
    'Dieses Gerät hat nicht genug Speicher für so viele Zeilen. Wähle einen kleineren Datensatz.',
  'The server did not send the rows. Try again later or choose another source.':
    'Der Server hat die Zeilen nicht geschickt. Versuche es später noch einmal oder wähle eine andere Quelle.',
} as const;
export const getProblemTexts = createTexts(problemsGerman);
export type ProblemTexts = ReturnType<typeof getProblemTexts>;
