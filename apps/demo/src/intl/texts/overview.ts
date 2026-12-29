import { createTexts } from '../createTexts.ts';

export const getOverviewTexts = createTexts({
  'Explorer': 'Explorer',
  'Docs': 'Doku',
  'Site': 'Website',
  'm-charts on GitHub': 'm-charts auf GitHub',
  'Open source · WebGL2 · WebGPU · Rust/WASM': 'Open Source · WebGL2 · WebGPU · Rust/WASM',
  'Explore millions of rows without giving up control': 'Millionen Zeilen erkunden, ohne die Kontrolle abzugeben',
  'm-charts is a charting library that does the heavy work in the browser: drawing, binning, zooming, selecting and filtering. You style individual rows, assign gestures and decide how your app responds to events. It works with any framework or none. Open source under the MIT license:':
    'm-charts ist eine Diagrammbibliothek, die im Browser die schwere Arbeit übernimmt: Zeichnen, Zusammenfassen, Zoomen, Auswählen und Filtern. Du gestaltest einzelne Zeilen, belegst Gesten und entscheidest, wie deine App auf Ereignisse reagiert. Das funktioniert mit jedem Framework oder ganz ohne. Open Source unter der MIT-\u2060Lizenz:',
  'Open the explorer': 'Explorer öffnen',
  'Browse charts': 'Diagramme ansehen',

  'Lab': 'Lab',
  'How far does your device go?': 'Wie viel schafft dein Gerät?',
  'Fly into a galaxy of millions of stars, let half a million new rows arrive per second, or write your name with points. The device test shows where the limit is, and why.':
    'Flieg in eine Galaxie aus Millionen Sternen, lass jede Sekunde eine halbe Million neue Zeilen ankommen oder schreib deinen Namen mit Punkten. Der Gerätetest zeigt, wo die Grenze liegt und warum.',
  'Open the lab': 'Lab öffnen',
  'Test my device': 'Mein Gerät testen',

  'What m-charts does, and what it leaves to you': 'Was m-charts übernimmt und was es dir überlässt',
  'm-charts does the work that has to stay fast with millions of rows. The decisions that shape your product stay in your code. Default gestures and axes get you started, and you can replace them.':
    'm-charts erledigt die Arbeit, die auch bei Millionen Zeilen schnell bleiben muss. Die Entscheidungen, die dein Produkt ausmachen, bleiben in deinem Code. Mit den mitgelieferten Gesten und Achsen kannst du sofort loslegen und sie später ersetzen.',
  'Topic': 'Thema',
  'You decide': 'Du bestimmst',
  'Data': 'Daten',
  'Bins, filters and transforms the rows you loaded': 'Fasst die geladenen Zeilen zusammen, filtert und rechnet sie um',
  'Where rows come from and which ones to load': 'Woher die Zeilen kommen und welche geladen werden',
  'Drawing': 'Zeichnen',
  'Draws your data on WebGPU or WebGL2, leaves out only what nobody could see, and can show the density instead':
    'Zeichnet deine Daten mit WebGPU oder WebGL2, lässt nur weg, was niemand sehen könnte, und kann stattdessen die Dichte zeigen',
  'The color and opacity of each row, and for points also size and shape': 'Farbe und Deckkraft jeder Zeile, bei Punkten auch Größe und Form',
  'Interaction': 'Bedienung',
  'Zooms, pans, selects and shows what is under the pointer, with default gestures for mouse and touch':
    'Zoomt, verschiebt, wählt aus und zeigt, was unter dem Zeiger liegt, mit fertigen Gesten für Maus und Touch',
  'What each gesture does: keep it, change it or handle it yourself': 'Was jede Geste tut: übernehmen, ändern oder selbst behandeln',
  'Selection': 'Auswahl',
  'Finds matching rows even when they are not drawn individually, can filter linked charts, and sends your code an event':
    'Findet passende Zeilen, auch wenn sie nicht einzeln gezeichnet sind, kann verknüpfte Diagramme filtern und meldet deinem Code ein Ereignis',
  'What happens next: update a table, save, start a query': 'Wie es weitergeht: Tabelle aktualisieren, speichern, Abfrage starten',
  'Interface': 'Oberfläche',
  'Optional axes, highlights, and the positions for your overlays': 'Achsen und Hervorhebungen nach Wunsch und die Positionen für deine eigenen Elemente',
  'Selection outlines, tooltips, legends and menus: your app draws them': 'Auswahlrahmen, Tooltips, Legenden und Menüs: die zeichnet deine App',

  'Start with your own rows': 'Leg mit deinen eigenen Zeilen los',
  'Copy the install command': 'Installationsbefehl kopieren',
  'Copy the example': 'Beispiel kopieren',
  'Copied': 'Kopiert',
  'Example': 'Beispiel',
  'More': 'Mehr',
  'Source on GitHub': 'Quellcode auf GitHub',

  'Steps': 'Schritte',
  'All rides': 'Alle Fahrten',
  'A million simulated taxi rides in linked charts.': 'Eine Million simulierte Taxifahrten in verknüpften Diagrammen.',
  'Rush hour': 'Stoßzeit',
  'Select the morning in one chart, and the others follow.': 'Wähle den Morgen in einem Diagramm aus, und die anderen folgen.',
  'Airport': 'Flughafen',
  'Zoom in on the flat line: rides at a fixed price.': 'Zoome auf die flache Linie: Fahrten zum Festpreis.',
  'The explorer: linked charts of a million rides': 'Der Explorer: verknüpfte Diagramme mit einer Million Fahrten',
  'The explorer: select in one chart and the others follow. It also opens your own CSV and Parquet files.':
    'Der Explorer: Wähle in einem Diagramm aus, und die anderen folgen. Er öffnet auch deine eigenen CSV- und Parquet-Dateien.',

  'Chart gallery': 'Diagramme',
  'WebGPU is not available in this browser, so the cards open the WebGL2 versions.':
    'WebGPU ist in diesem Browser nicht verfügbar. Die Karten öffnen deshalb die Versionen mit WebGL2.',
  'Every chart runs on WebGPU and WebGL2. Only the table needs neither. Pick a renderer.':
    'Jedes Diagramm läuft mit WebGPU und WebGL2. Nur die Tabelle braucht keins von beiden. Wähle einen Renderer.',
  'Renderer': 'Renderer',
  'up to {$count} rows': 'bis {$count} Zeilen',
  'checking…': 'wird geprüft …',
  'not available': 'nicht verfügbar',
  'in every browser': 'in jedem Browser',
  'Scatter': 'Streudiagramm',
  'Zoom, pan, lasso, and measure in point, bubble, and heat map views.': 'Zoomen, verschieben, mit dem Lasso auswählen und messen: als Punkte, Blasen oder Heatmap.',
  'Lines': 'Linien',
  'Follow values over time as lines or areas. Single peaks stay visible at every zoom.':
    'Verfolge Werte über die Zeit als Linien oder Flächen. Einzelne Spitzen bleiben bei jedem Zoom sichtbar.',
  'Map': 'Karte',
  'Positions, paths, and directions on any map: flat, as a globe, or over mountains.':
    'Positionen, Wege und Richtungen auf jeder Karte: flach, als Globus oder über Bergen.',
  'Histogram': 'Histogramm',
  'Stacked distributions with bin-size control, selection, and pre-aggregated input.':
    'Gestapelte Verteilungen mit einstellbarer Balkenbreite, Auswahl und fertig zusammengefassten Daten.',
  'Parallel coordinates': 'Parallele Koordinaten',
  'Compare records across many axes with brushing, axis zoom, and hover inspection.':
    'Vergleiche Zeilen über viele Achsen hinweg: Bereiche auswählen, Achsen zoomen, Details zeigen.',
  'Table': 'Tabelle',
  'Scroll, sort, and select every row, or flatten the rows until all of them fit on the screen.':
    'Scrolle, sortiere und wähle jede Zeile aus, oder mach die Zeilen flacher, bis alle auf den Bildschirm passen.',
  'All rows at a glance': 'Alle Zeilen auf einen Blick',
  'Multiple tables': 'Mehrere Tabellen',
  '50 turbines': '50 Windräder',
  'Areas': 'Flächen',
  'Globe': 'Globus',
  'Zurich in 3D': 'Zürich in 3D',
  'Search names': 'Namen suchen',
  'Formulas': 'Formeln',
  'Pre-aggregated bars': 'Fertige Balken',
  'Streaming': 'Streaming',
  'Server stream': 'Server-Stream',
  '{$chart} variants': 'Varianten: {$chart}',
  '{$chart} {$renderer} variants': 'Varianten: {$chart} mit {$renderer}',
  'Open scatter': 'Streudiagramm öffnen',
  'Open lines': 'Linien öffnen',
  'Open map': 'Karte öffnen',
  'Open histogram': 'Histogramm öffnen',
  'Open table': 'Tabelle öffnen',
  'Open parallel coordinates': 'Parallele Koordinaten öffnen',
});

/** Texts with links in them. */
export const overviewLinkTexts = {
  'm-charts gives you fast building blocks, not a ready-made dashboard. Your coding agent can build the rest: {#link}the documentation{/link} also comes as a single file for it.':
    'm-charts liefert dir schnelle Bausteine, kein fertiges Dashboard. Den Rest kann dein Coding-Agent bauen: {#link}Die Doku{/link} gibt es für ihn auch als eine einzige Datei.',
  'Where many rows share a pixel, a chart leaves out what others cover, or shows the density instead. Selections still use all rows. The picture of the map uses data from {#link}OpenStreetMap{/link}.':
    'Wo sich viele Zeilen ein Pixel teilen, lässt ein Diagramm weg, was andere verdecken, oder zeigt stattdessen die Dichte. Eine Auswahl nutzt trotzdem alle Zeilen. Das Bild der Karte verwendet Daten von {#link}OpenStreetMap{/link}.',
} as const;
