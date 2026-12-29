import { createTexts } from '../createTexts.ts';
import { gesturesGerman } from './gestures.ts';
import { sampleGerman } from './samples.ts';
import { workbenchGerman } from './workbench.ts';

export const getLineTexts = createTexts({
  'Compact columns: four bytes for the time and two for each value.': 'Kompakte Spalten: vier Bytes für die Zeit und zwei für jeden Wert.',
  ...gesturesGerman,
  ...sampleGerman,
  ...workbenchGerman,

  'Zoom both axes': 'Beide Achsen zoomen',
  'Zoom in time': 'In der Zeit zoomen',
  'Zoom the values': 'Die Werte zoomen',
  'Zoom both': 'Beides zoomen',
  'Line width': 'Linienstärke',

  'Find a peak': 'Finde eine Spitze',
  'Three single readings of the gearbox jump above 110 °C. They stay visible among all rows. Drag across one until you see the row.':
    'Drei einzelne Messwerte des Getriebes springen über 110 °C. Sie bleiben zwischen allen Zeilen sichtbar. Zieh über einen davon, bis du die Zeile siehst.',
  'Zoom together': 'Zusammen zoomen',
  'The charts share the time axis. Zoom in one, and the others follow.':
    'Die Diagramme teilen sich die Zeitachse. Zoome in einem, und die anderen folgen.',
  'Hold Shift and move the mouse to read all lines at one moment.':
    'Halte Umschalt und bewege die Maus, um alle Linien zu einem Zeitpunkt abzulesen.',
  'Gaps and standstill': 'Lücken und Stillstand',
  'From 11 October the turbine sent nothing for a day. A week later it stood still, although the wind blew.':
    'Ab dem 11. Oktober sendete das Windrad einen Tag lang nichts. Eine Woche später stand es still, obwohl der Wind wehte.',
  'Many lines': 'Viele Linien',
  'One column holds all turbines, and another one says whose row it is. Three of them behave differently.':
    'Eine Spalte enthält alle Windräder, und eine andere sagt, zu welchem eine Zeile gehört. Drei davon verhalten sich anders.',
  'Name a line': 'Eine Linie benennen',
  'Hold Shift and move the mouse to see which turbine a line belongs to.':
    'Halte Umschalt und bewege die Maus, um zu sehen, zu welchem Windrad eine Linie gehört.',
  'Drag one finger to zoom into an area, or use two to zoom and pan. Tap for the values. Hold and drag to select. Double tap to undo a zoom.':
    'Zieh mit einem Finger, um in einen Bereich zu zoomen, oder mit zweien, um zu zoomen und zu verschieben. Tippe für die Werte. Halte und zieh, um auszuwählen. Tippe doppelt, um einen Zoom rückgängig zu machen.',

  '{$count :number} series': '{$count :number} Reihen',
  'Line chart panel': 'Bereich mit dem Liniendiagramm',
  'Line chart of a signal from a server': 'Liniendiagramm eines Signals von einem Server',
  'Line charts of wind, power and temperature over a month': 'Liniendiagramme von Wind, Leistung und Temperatur über einen Monat',
  'The chart could not start.': 'Das Diagramm konnte nicht starten.',
  'One turbine': 'Ein Windrad',
  '{$count :number} turbines': '{$count :number} Windräder',
  'The stream that also feeds the scatter plot. It has 5,000 records.': 'Derselbe Stream wie beim Streudiagramm. Er hat 5.000 Zeilen.',
  'Values': 'Werte',
  'Made-up measurements of a wind farm over one month.': 'Erfundene Messwerte eines Windparks über einen Monat.',
  'Made-up measurements of a wind turbine over one month.': 'Erfundene Messwerte eines Windrads über einen Monat.',
  'Areas': 'Flächen',
  'Connect lines across gaps': 'Linien über Lücken hinweg verbinden',
  'Wind and power': 'Wind und Leistung',
  'Two charts': 'Zwei Diagramme',
  'Two Y axes': 'Zwei Y-Achsen',

  'Wind (m/s)': 'Wind (m/s)',
  'Power (kW)': 'Leistung (kW)',
  'Gearbox (°C)': 'Getriebe (°C)',
  'Temperature (°C)': 'Temperatur (°C)',
  'Expected at this wind': 'Bei diesem Wind erwartet',
  'Turbine {$number}': 'Windrad {$number}',
  'Turbine {$number}, {$note}': 'Windrad {$number}, {$note}',
  'gearbox runs hot': 'Getriebe zu heiß',
  'low output': 'wenig Leistung',
  'long standstill': 'langer Stillstand',
  '{$count :number} other turbines': '{$count :number} andere Windräder',
  'Signal value': 'Signalwert',
  'Timestamp': 'Zeitpunkt',

  'Lines in {$name}': 'Linien in {$name}',
  'Difference': 'Unterschied',
  'Value': 'Wert',
  '{$amount} days': '{$amount} Tage',
  'Show {$name}': '{$name} einblenden',
  'Hide {$name}': '{$name} ausblenden',
  'missing': 'fehlt',
});
export type LineTexts = ReturnType<typeof getLineTexts>;
