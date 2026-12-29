import { createTexts } from '../createTexts.ts';
import { gesturesGerman } from './gestures.ts';
import { sampleGerman } from './samples.ts';
import { workbenchGerman } from './workbench.ts';

export const getMapTexts = createTexts({
  ...gesturesGerman,
  ...sampleGerman,
  ...workbenchGerman,

  'Zoom': 'Zoomen',
  'Move the map': 'Karte verschieben',
  'Turn and tilt': 'Drehen und neigen',
  'North to the top': 'Norden nach oben',
  'Size of points and lines': 'Größe von Punkten und Linien',

  'Find a loop': 'Finde eine Schleife',
  'Three flights circle near Frankfurt before they land. Zoom in there until you see the loops.':
    'Drei Flüge kreisen bei Frankfurt, bevor sie landen. Zoome dort hinein, bis du die Schleifen siehst.',
  'Follow a flight': 'Folge einem Flug',
  'One flight from Frankfurt to New York turns around over the ocean. Select its path, then select the whole flight.':
    'Ein Flug von Frankfurt nach New York kehrt über dem Ozean um. Wähle seinen Weg aus und dann den ganzen Flug.',
  'Hold Shift and move the mouse over a path.': 'Halte Umschalt und fahre mit der Maus über einen Weg.',
  'Move the mouse over a path.': 'Fahre mit der Maus über einen Weg.',
  'Leave the plane': 'Raus aus der Ebene',
  'Switch to the globe, or tilt the map with real heights to see how flights line up to land.':
    'Wechsle zum Globus, oder neige die Karte mit echten Höhen. So siehst du, wie sich Flüge zur Landung aufreihen.',
  'Drag one finger to zoom into an area, or use two to zoom, move and turn. Tap for the values. Hold and drag to select. Double tap to undo a zoom.':
    'Zieh mit einem Finger, um in einen Bereich zu zoomen, oder mit zweien, um zu zoomen, zu verschieben und zu drehen. Tippe für die Werte. Halte und zieh, um auszuwählen. Tippe doppelt, um einen Zoom rückgängig zu machen.',
  'Drag one finger to move the map, or use two to zoom and turn. Tap for the values. Hold and drag to select. Double tap to zoom in.':
    'Zieh mit einem Finger, um die Karte zu verschieben, oder mit zweien, um zu zoomen und zu drehen. Tippe für die Werte. Halte und zieh, um auszuwählen. Tippe doppelt, um hineinzuzoomen.',

  'Gestures': 'Gesten',
  'Like the other charts': 'Wie die Diagramme',
  'Like usual maps': 'Wie übliche Karten',
  'Drag to zoom into an area. The wheel changes the size, with Ctrl it zooms.':
    'Zieh, um in einen Bereich zu zoomen. Das Mausrad ändert die Größe, mit Strg zoomt es.',
  'Drag one finger to zoom into an area. Two fingers move the map.':
    'Zieh mit einem Finger, um in einen Bereich zu zoomen. Zwei Finger verschieben die Karte.',
  'Drag to move the map. The wheel zooms, with Ctrl it changes the size.':
    'Zieh, um die Karte zu verschieben. Das Mausrad zoomt, mit Strg ändert es die Größe.',
  'Drag one finger to move the map. Hold and drag to select.':
    'Zieh mit einem Finger, um die Karte zu verschieben. Halte und zieh, um auszuwählen.',
  'Zoom and direction': 'Zoom und Richtung',
  'Zoom in': 'Hineinzoomen',
  'Zoom out': 'Herauszoomen',
  'Turn north to the top': 'Norden nach oben drehen',

  'Map panel': 'Bereich mit der Karte',
  'Map of the flights of one day': 'Karte der Flüge eines Tages',
  'The map did not load. The data shows without it.': 'Die Karte wurde nicht geladen. Die Daten siehst du trotzdem.',
  'Some map data could not be read.': 'Ein Teil der Kartendaten konnte nicht gelesen werden.',
  'Try again': 'Erneut versuchen',
  'The map could not start.': 'Die Karte konnte nicht starten.',
  'One day of flights': 'Flüge eines Tages',
  'Made-up flights between real airports, one position about every half minute or more often.':
    'Erfundene Flüge zwischen echten Flughäfen, etwa alle halbe Minute eine Position.',
  'Compact columns: place, height and flight in twelve bytes.': 'Kompakte Spalten: Ort, Höhe und Flug in zwölf Bytes.',
  'Map': 'Karte',
  'Map source': 'Kartenquelle',
  'Online': 'Online',
  'Local': 'Lokal',
  'Local file': 'Lokale Datei',
  'Protomaps': 'Protomaps',
  'Aerial imagery': 'Luftbild',
  'Elevation': 'Höhenmodell',
  'Protomaps v4 · MVT': 'Protomaps v4 · MVT',
  'PNG, JPEG or WebP': 'PNG, JPEG oder WebP',
  'Terrarium · PNG or lossless WebP': 'Terrarium · PNG oder verlustfreies WebP',
  'Choose file for {$layer}': 'Datei wählen für {$layer}',
  'Remove file for {$layer}': 'Datei entfernen für {$layer}',
  'Reading file…': 'Datei wird gelesen…',
  'Choose a Protomaps v4 archive with vector tiles (MVT).': 'Wähle ein Protomaps-v4-Archiv mit Vektorkacheln (MVT).',
  'Choose imagery with PNG, JPEG or WebP tiles.': 'Wähle ein Luftbild mit Kacheln im Format PNG, JPEG oder WebP.',
  'Choose Terrarium heights in PNG or lossless WebP tiles.': 'Wähle Terrarium-Höhendaten als PNG oder verlustfreies WebP.',
  'Cannot read this file. Choose a valid PMTiles v3 archive.': 'Datei nicht lesbar. Wähle ein gültiges PMTiles-Archiv der Version 3.',
  'Download example files': 'Beispieldateien herunterladen',
  'Download entire archives to open them under Local.': 'Lade ganze Archive herunter und öffne sie unter „Lokal“.',
  '{$size} MB': '{$size} MB',
  'The browser opens your .pmtiles files without uploading them. Elevation is optional.':
    'Der Browser öffnet deine .pmtiles-Dateien ohne Upload. Das Höhenmodell ist optional.',
  'Choose a local basemap or aerial image to see it behind the flights.':
    'Wähle eine lokale Grundkarte oder ein Luftbild als Hintergrund für die Flüge.',
  'Supported files': 'Unterstützte Dateien',
  'PMTiles v3, uncompressed or gzip. Protomaps v4 layers must include roads, places and water with a kind field.':
    'PMTiles v3, unkomprimiert oder mit gzip. Bei Protomaps v4 brauchen die Ebenen roads, places und water jeweils ein Feld namens kind.',
  'Raster tiles must be 256 or 512 px square. Elevation files must specify Terrarium or credit Mapterhorn.':
    'Rasterkacheln müssen quadratisch sein, mit 256 oder 512 px je Seite. Höhendaten müssen Terrarium als Format oder Mapterhorn als Quelle angeben.',
  'From Zurich Airport to the lake. This site serves only the PMTiles data needed for the current view.':
    'Vom Flughafen Zürich bis zum See. Diese Seite liefert nur die PMTiles-Daten für den aktuellen Ausschnitt.',
  'Sources and licences for the examples': 'Quellen und Lizenzen der Beispiele',
  'The map and elevation files cover different areas.': 'Karte und Höhenmodell decken unterschiedliche Gebiete ab.',
  'Reset map view': 'Ansicht zurücksetzen',
  'Basemap': 'Grundkarte',
  'Satellite': 'Satellit',
  'None': 'Ohne',
  'Projection': 'Projektion',
  'Flat': 'Flach',
  'Globe': 'Globus',
  'Terrain with mountains in 3D': 'Gelände mit Bergen in 3D',
  'Show the approach to Zurich in 3D': 'Anflug auf Zürich in 3D zeigen',
  'Show the world': 'Ganze Welt zeigen',
  'Layers': 'Ebenen',
  'Paths': 'Wege',
  'Positions': 'Positionen',
  'Headings': 'Kurse',
  'Direct routes': 'Direkte Routen',
  'Headings are lines of 3 km. Zoom in to see their direction.': 'Kurse sind Linien von 3 km. Zoome hinein, um ihre Richtung zu sehen.',
  'A stream keeps the layers and heights that it starts with.': 'Ein Stream behält die Ebenen und Höhen, mit denen er startet.',
  'Ground': 'Am Boden',
  'Real': 'Echt',
  '{$count} times': '{$count}-fach',
  'Select the whole flights': 'Ganze Flüge auswählen',
  'Pins': 'Stecknadeln',
  'Mark places of your own and drag them where they belong.': 'Markiere eigene Orte und zieh sie dorthin, wo sie hingehören.',
  'Add a pin': 'Stecknadel setzen',
  'Remove all pins': 'Alle Stecknadeln entfernen',
  '{$latitude}° N, {$longitude}° E': '{$latitude}° N, {$longitude}° O',
  '{$latitude}° N, {$longitude}° W': '{$latitude}° N, {$longitude}° W',
  '{$latitude}° S, {$longitude}° E': '{$latitude}° S, {$longitude}° O',
  '{$latitude}° S, {$longitude}° W': '{$latitude}° S, {$longitude}° W',

  '{$from} to {$to}': '{$from} – {$to}',
  'Flight {$name}': 'Flug {$name}',
  'Note': 'Hinweis',
  'Circled before landing': 'Kreiste vor der Landung',
  'Turned back': 'Umgekehrt',
  'Here': 'Hier',
  '{$count :number} positions': '{$count :number} Positionen',
  'missing': 'fehlt',

  // Airports whose names differ
  'Munich': 'München',
  'Rome': 'Rom',
  'Vienna': 'Wien',
  'Zurich': 'Zürich',
  'Lisbon': 'Lissabon',
  'Copenhagen': 'Kopenhagen',
  'Athens': 'Athen',
  'Warsaw': 'Warschau',
  'Cairo': 'Kairo',
  'Addis Ababa': 'Addis Abeba',
  'Cape Town': 'Kapstadt',
  'Riyadh': 'Riad',
  'Singapore': 'Singapur',
  'Hong Kong': 'Hongkong',
  'Beijing': 'Peking',
  'Tokyo': 'Tokio',
  'Mexico City': 'Mexiko-Stadt',
  'Panama City': 'Panama-Stadt',
  'Sao Paulo': 'São Paulo',
  'Bogota': 'Bogotá',
});
export type MapTexts = ReturnType<typeof getMapTexts>;
