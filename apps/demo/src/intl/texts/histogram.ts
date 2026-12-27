import { createTexts } from '../createTexts.ts';
import { recordsGerman } from './records.ts';
import { workbenchGerman } from './workbench.ts';

export const getHistogramTexts = createTexts({
  ...recordsGerman,
  ...workbenchGerman,

  'Compact columns: four bytes for the value and one for the phase, which also tells the color.':
    'Kompakte Spalten: vier Bytes für den Wert und eines für die Phase, das auch die Farbe bestimmt.',
  'Zoom by rectangle direction': 'Rechteck ziehen und in seine Richtung zoomen',
  'Force both-axis box zoom': 'Immer beide Achsen zoomen',
  'Select bins': 'Balken auswählen',
  'Lasso bins': 'Balken mit dem Lasso auswählen',
  'Append to current selection': 'Zur Auswahl hinzufügen',
  'Measure between bins': 'Zwischen Balken messen',
  'Adjust bin size over a subplot': 'Balkenbreite über einem Teildiagramm ändern',

  'Rectangle zoom': 'Mit dem Rechteck zoomen',
  'Left-drag across bins; drag direction picks x or y, Alt+Shift forces both axes.':
    'Zieh mit links über Balken. Die Richtung bestimmt X oder Y, Alt+Umschalt zoomt immer beide Achsen.',
  'Right-drag bins, or hold Ctrl while right-dragging to append.': 'Zieh mit rechts über Balken. Mit Strg kommen sie zur Auswahl dazu.',
  'Wheel over a continuous subplot changes bin size; Alt+wheel zooms x, Shift+wheel zooms y, Ctrl+wheel zooms both axes.':
    'Das Mausrad ändert über einem Teildiagramm mit Zahlen die Balkenbreite. Mit Alt zoomt es X, mit Umschalt Y, mit Strg beide Achsen.',
  'Hold Shift while right-dragging to compare two bin positions.': 'Halte Umschalt und zieh mit rechts, um zwei Balken zu vergleichen.',
  'Middle-drag a subplot to move through the current viewport.': 'Zieh mit der mittleren Taste, um den Ausschnitt zu verschieben.',
  'Drag one finger to zoom into an area, or use two to zoom and pan. Tap a bin to inspect. Hold and drag to select. Double tap to undo a zoom.':
    'Zieh mit einem Finger, um in einen Bereich zu zoomen, oder mit zweien, um zu zoomen und zu verschieben. Tippe auf einen Balken für Details. Halte und zieh, um auszuwählen. Tippe doppelt, um einen Zoom rückgängig zu machen.',

  'No export yet.': 'Noch nichts exportiert.',
  'Copied {$count :number} selected IDs.': '{$count :number} ausgewählte IDs kopiert.',
  'Downloaded {$count :number} selected records.': '{$count :number} ausgewählte Zeilen heruntergeladen.',
  'Record export unavailable for selected aggregate bins without membership.': 'Zu diesen fertigen Balken gibt es keine einzelnen Zeilen.',
  'Record export unavailable for this bar payload.': 'Zu diesen fertigen Balken gibt es keine einzelnen Zeilen.',
  'Histogram chart panel': 'Bereich mit dem Histogramm',
  'Loading histogram data': 'Daten des Histogramms werden geladen',
  'Histogram renderer error.': 'Fehler beim Zeichnen des Histogramms.',
  'The browser passes response.body to the incremental JSON-record decoder, maps each batch to histogram columns, and never materializes the complete HTTP payload first.':
    'Der Browser liest die JSON-Antwort Stück für Stück und macht aus jedem Stapel Spalten für das Histogramm. Er wartet nie auf die ganze Antwort.',
  'Streaming uses the same renderer, axes, aggregation, and interactions. Batches come from the shared browser-local dataset; the seeded worker is used only when no stored copy exists.':
    'Streaming nutzt denselben Renderer, dieselben Achsen und dieselbe Bedienung. Die Stapel kommen aus dem gemeinsamen Datensatz im Browser. Nur wenn er fehlt, erzeugt sie ein Worker.',
  'Includes process phase, acceptance, signal value, and the original record colors.': 'Enthält Prozessphase, Abnahme, Signalwert und die ursprünglichen Farben der Zeilen.',
  'Every selected record contributes to aggregation at every size. Multiple tables adds the same fixed 1,000-record secondary table.':
    'Bei jeder Größe zählt jede Zeile. „Mehrere Tabellen“ fügt eine zweite Tabelle mit 1.000 Zeilen hinzu.',
  'Input mode': 'Eingabe',
  'Raw records': 'Einzelne Zeilen',
  'pre-aggregated (bypassed)': 'schon zusammengefasst (nicht nötig)',
  'bar payload': 'fertige Balken',
  'm-histogram subplot size controls': 'Größe der Teildiagramme',
  'Selected bins': 'Ausgewählte Balken',
  'Selected records': 'Ausgewählte Zeilen',

  'Renderer and bin metrics': 'Messwerte zu Renderer und Balken',
  'Bin update': 'Neue Balken',
  '{$name} requested {$size}': '{$name}: gewünscht {$size}',
  '{$name} requested {$size} effective {$actual}': '{$name}: gewünscht {$size}, tatsächlich {$actual}',
  'Visible bins': 'Sichtbare Balken',
  '{$actual :number} effective / {$requested :number} requested': '{$actual :number} tatsächlich / {$requested :number} gewünscht',
  'Bins': 'Balken',
  'Populated': 'Gefüllt',
  'Stacks': 'Stapel',
  'Aggregate ms': 'Zusammenfassen',
  'Indexed rows': 'Zeilen im Index',
  'Visited rows': 'Gelesene Zeilen',
  'Reused subplots': 'Wiederverwendete Teildiagramme',
  'Render ms': 'Zeichnen',
  'Source index': 'Zeilen der Balken',
  'aggregate only': 'nur Balken',

  '{$count :number} records': '{$count :number} Zeilen',
  'Queued bin update': 'Neue Balkenbreite',
  'Rebuilding visible bins': 'Sichtbare Balken werden berechnet',
  'Finalizing visible membership': 'Zeilen werden zugeordnet',
  'Updating bins': 'Balken werden berechnet',
  'Reference {$range} with {$count :number} records': 'Ausgangspunkt {$range} mit {$count :number} Zeilen',
  'Source n/a': 'Ohne Quelle',
  'dataset {$name}': 'Datensatz {$name}',
  'table {$name}': 'Tabelle {$name}',
  'field {$name}': 'Feld {$name}',
  'count {$delta}': 'Anzahl {$delta}',
  'center {$delta}': 'Mitte {$delta}',
});
export type HistogramTexts = ReturnType<typeof getHistogramTexts>;
