---
title: Karten
description: Zeig Millionen Positionen und Wege, flach oder als Globus, über einer Karte deiner Wahl oder ohne.
source: 34e82c453a48
---

`createMapPlot` zeichnet Punkte, Wege, Strahlen und Verbindungen über Längen- und Breitengrad.
Datenformat, Gesten, Befehle und Ereignisse sind die des [Streudiagramms](/guides/scatter/). Die Karte
zeigt sie flach oder als Globus, gedreht und geneigt.

::example{name="map"}

Das Diagramm zeichnet deine Daten. Die Karte darunter kommt aus einer Bibliothek deiner Wahl oder
bleibt leer wie in diesem Beispiel. Ohne `viewport` zeigt das Diagramm alle Zeilen.

## Eine Karte darunter legen

`createMapLibreBasemap` verbindet eine Karte von
[MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/). m-charts hängt nicht davon ab: Installiere
`maplibre-gl` in deiner App, für einen Globus ab Version 5.

::code{name="put"}

- Das Diagramm liegt auf einem eigenen Canvas über der ganzen Karte, auch über ihren Beschriftungen.
  Beide bewegen sich im selben Bild.
- Mit `interactive: false` reagieren nur die Gesten des Diagramms. Eine Karte mit eigenen Gesten oder
  Bedienelementen funktioniert auch: Das Diagramm folgt ihr.
- Ohne `viewport` beginnt das Diagramm dort, wo die Karte ist. `fitBounds()` zeigt alle Zeilen.
- Den Stil der Karte kannst du jederzeit wechseln. Das Diagramm bleibt, wie es ist.
- Die Projektion wählst du mit `map.setProjection()`. Das Diagramm folgt.

**Kacheln.** Du wählst den Dienst und hältst dich an seine Bedingungen. Die meisten möchten, dass du
ihre Quellen nennst. Das übernimmt die Quellenangabe von MapLibre. Die Demo nutzt
[VersaTiles](https://versatiles.org) und [OpenFreeMap](https://openfreemap.org), beide ohne
Schlüssel. Ein solcher Dienst sieht, welche Gegend jemand betrachtet, bekommt aber keine deiner
Zeilen.

**PMTiles.** Die [Kartendemo](https://m-charts.matthiaslettl.com/m-map?lang=de) startet
mit der Weltkarte eines externen Anbieters (**Kartendienst**). Wähle unter
**Kartenquelle** die **Demo-Dateien**, um Zürich zu erkunden. Der Browser liest aus den
Archiven der Demo-Website nur die Daten für den sichtbaren Ausschnitt. **Gelände**
zeigt auf Straßenkarten Höhenfarben und Schummerung. **3D** am Kompass neigt die
Karte und schaltet das Gelände ein. Das Luftbild folgt dem Gelände und behält
seine Farben. Mit **2D** wechselst du zurück zur Draufsicht.

Unter **Eigene Quellen** öffnest du eine PMTiles-Datei vom Gerät oder gibst
ihre direkte HTTPS-Adresse ein und wählst **Öffnen**. Für Grundkarte, Luftbild
und Höhenmodell kannst du Dateien und URLs kombinieren. Probiere das mit den
Downloads unter **Demo-Dateien** aus. Lokale Dateien bleiben auf deinem Gerät.
Geteilte Links enthalten die eingegebenen Adressen nicht. Der jeweilige Server
sieht die angefragten Ausschnitte und muss
[HTTP-Range-Anfragen und CORS](https://docs.protomaps.com/pmtiles/cloud-storage) unterstützen.

Um eine Weltkarte auszuprobieren, wähle bei einer Ebene **URL** und dann
**URL einsetzen**. Du kannst die Adresse bearbeiten. Erst **Öffnen** stellt
eine Verbindung zum Anbieter her. [Jason Tally](https://tiles.jasontally.com/en/)
hostet die Protomaps-Grundkarte als unabhängiger Anbieter.
[Mapterhorn](https://mapterhorn.com/data-access/) liefert Luftbild und
Höhenmodell. Die Links auf der Karte führen zu den Originalquellen und
Lizenzen. Die Anbieter können die Archive ändern oder entfernen.

Die App registriert das [PMTiles-Protokoll bei MapLibre](https://docs.protomaps.com/pmtiles/maplibre).
Es liest eine URL mit HTTP-Range-Anfragen oder eine
[im Browser ausgewählte Datei](https://pmtiles.io/typedoc/classes/FileSource.html).
Die Demo bringt Stil und Schriften mit. Beide PMTiles-Varianten kommen ohne
Kartendienst aus und verwenden dasselbe `createMapLibreBasemap`.

## Daten

| Spalte | Bedeutung |
| --- | --- |
| `ids` | Eine ID pro Zeile. |
| `x` | Längengrad in Grad. |
| `y` | Breitengrad in Grad und jede andere Zahl, die eine Ebene liest, ein Array pro Schlüssel. |
| `series` | Optionale Codes von 0 bis 65.535. Zeilen mit demselben Code bilden einen Weg. |
| `color` mit `colorFormat`, `opacity`, `size`, `shape`, `rotation`, `width` | Optional das Aussehen einzelner Zeilen. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` und die übrigen Spalten eines Streudiagramms | Wie beim [Streudiagramm](/guides/scatter/#daten). |

Nimm `Float64Array` für Positionen, wenn es auf Meter ankommt: Ein `Float32Array` liegt nahe dem 180.
Längengrad bis zu 1 m daneben. Das Diagramm hält Positionen auf einen Zentimeter genau, außer auf den
letzten 200 m vor dem Rand der flachen Karte.

Eine Zeile ohne endlichen Längen- oder Breitengrad wird nicht gezeichnet und unterbricht ihren Weg.
Die flache Karte endet bei [85,05° Nord und Süd](https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames).
Zeilen näher an den Polen werden dort gezeichnet.

Für neue Daten übergibst du `plot.update({ columns })` ein neues `columns`-Objekt, auch wenn dieselben
Arrays darin stecken.

## Ebenen

`spec.layers` listet auf, was gezeichnet wird, von hinten nach vorn. Alle Ebenen teilen sich die
Zeilen. Eine Auswahl markiert eine Zeile also in jeder davon.

| Art | Zeichnet | Braucht |
| --- | --- | --- |
| `point` | Einen Punkt pro Zeile. `angleKey` dreht seine Form mit der Karte, zum Beispiel einen Pfeil in Fahrtrichtung. | `yKey` |
| `line` | Einen Weg durch die Zeilen jeder Reihe, in der Reihenfolge der Tabelle. | `yKey` |
| `ray` | Eine Linie von jeder Zeile in eine Richtung. `lengthKey` oder `length` in Metern. | `yKey`, `angleKey` |
| `segment` | Eine Linie von jeder Zeile zu einem anderen Ort, zum Beispiel vom Start zum Ziel. | `yKey`, `endXKey`, `endYKey` |

::code{name="layers"}

Winkel sind Grad im Uhrzeigersinn ab Norden. Jede Ebene kann `color`, `opacity`, `label`, `visible` und
eine `id` setzen. Ohne eigene ist ihre Art die ID, und weitere Ebenen dieser Art
bekommen eine Nummer, etwa `point-2`.
`xKey` nimmt den Längengrad aus einer Spalte in `y` statt aus `x`.

| Aussehen | Ebene | Reihe (`spec.series`) | Zeile (`columns`) | Für alle |
| --- | --- | --- | --- | --- |
| Farbe | `color` von 0 bis 255 | `color` | `color` | `theme.layerColors` |
| Deckkraft | `opacity` | `opacity` | `opacity` | `opacityScale` |
| Radius in CSS-Pixeln | `size`, standardmäßig 4 | | `size` | `sizeScale` |
| Breite in CSS-Pixeln | `width`, standardmäßig 2 | `width` | `width` | `sizeScale` |
| Strichmuster | `dash` | `dash` | | |
| Form | `shape` | | `shape` | |

Eine Zeile geht ihrer Reihe vor, und eine Reihe der Ebene. Nur die Deckkraft wird multipliziert.
`rowStyles: false` lässt die Zeilen außer Acht. Die Standardfarben sind für helle Karten gewählt. Auf dunklen übergibst du
`theme: { layerColors: DEFAULT_MAP_COLORS_DARK }`.

Wege und Verbindungen sind auf der flachen Karte gerade. Sie nehmen den kürzeren Weg um die Erde, auch
über den 180. Längengrad. Für einen Großkreis fügst du Zeilen dazwischen ein, zum Beispiel mit
`moveMapPosition`.

Bis 100.000 Punkte je Ebene liegen spätere Zeilen über früheren. Bei mehr Punkten liegt eine
gleichmäßige Stichprobe oben, und zwar in jeder Zoomstufe dieselbe.

## Ansicht

Eine Ansicht hat eine Mitte (`center`), eine Zoomstufe (`zoom`) und auf Wunsch eine Drehung
(`bearing`) und eine Neigung (`pitch`) in Grad. Bei Zoomstufe 0 ist die Welt 512 CSS-Pixel breit, und
jede Stufe verdoppelt sie, wie in MapLibre.

::code{name="view"}

Das Gebiet endet kurz vor dem Horizont einer geneigten Karte und am Rand eines Globus. `x.max` liegt
über 180, wenn es die Datumsgrenze überschreitet.

`project` und `unproject` rechnen zwischen Grad und CSS-Pixeln um. Eigenes HTML platzierst du mit
`project` über der Karte, zusammen mit dem Ereignis `viewportrender`, das auf jedes Bild folgt.

Die früheren Ansichten behält deine App. `viewportundorequest` fragt nach der letzten:

::code{name="view-2"}

## Globus, Neigung, Höhe und Gelände

`projection: 'globe'` zeigt die Erde als Kugel, die beim Hineinzoomen in die flache Karte übergeht. Mit
einer Karte darunter stellst du die Projektion dort ein. Nur ein Globus zeigt Orte jenseits von 85 Grad
Nord und Süd. Eine flache Karte endet dort.

Ziehen dreht den Globus und ändert nie seine Größe. Bei gleichem Zoom ist ein Globus näher an den Polen
größer, deshalb sinkt sein Zoom auf dem Weg dorthin. Er kann also unter `minZoom` liegen, das am Äquator
gilt.

`altitudeKey` nennt eine Spalte mit Metern. Eine Zeile steht dann über ihrem Platz am Boden, was du
siehst, sobald die Karte geneigt ist. Ebenen der Art `segment` nehmen auch `endAltitudeKey`. Eine
Ansicht, die alle Zeilen zeigt, bleibt über der höchsten davon. Für ein eigenes Gebiet ergänzt du
dessen `altitude` in Metern.

MapLibre kann mit
[`setTerrain`](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#setterrain) Berge zeigen. Der
Boden hat dann seine echte Höhe über dem Meer. Gib deinen Ebenen deshalb ebenfalls Höhen über dem Meer.
Zeilen ohne Höhe werden auf Meereshöhe gezeichnet, also unter dem Boden. Berge und Gebäude verdecken
deine Daten nie, denn das Diagramm liegt über der Karte.

## Viele Zeilen

- **Punkte.** Bis zu 3 Millionen Punkte pro Ebene werden sofort gezeichnet. Darüber siehst du zuerst
  eine gleichmäßige Stichprobe, und sobald die Ansicht ruht, ergänzt das Diagramm in einem Moment alle
  übrigen Zeilen. Punkte, die andere ganz verdecken, fallen weg, was am Bild nichts ändert. Hover und
  Auswahl nutzen immer alle Zeilen, und jeder ausgewählte Punkt ist zu sehen.
- **Wege.** In Ruhe siehst du jedes Stück zwischen zwei Zeilen, außer denen, die andere verdecken, und
  Schritten von weniger als einem halben Pixel. Das erste Bild hat die vordersten Stücke, der Rest folgt.
  Läuft ein einzelner Weg mit 100 Millionen Zeilen über die ganze Karte, dauert das ein paar Sekunden.
  Die Seite bleibt so lange bedienbar.
- **Richtungen und direkte Verbindungen.** Das erste Bild hat so viele, wie in ein Bild passen, höchstens
  500.000 pro Ebene, als gleichmäßige Stichprobe. In Ruhe folgen alle anderen in kurzen Schritten. Hover
  und Auswahl nutzen immer alle Zeilen.
- **Während sich die Ansicht bewegt,** bekommt eine langsame Grafikkarte weniger Punkte. Reicht das auf
  einer flachen Karte ohne Höhen nicht, verschiebt das Diagramm sein letztes Bild und zeichnet das
  nächste in kurzen Schritten. An den Rändern kommen neue Orte dann einen Moment später dazu. Ohne
  Grafikkarte zeigt eine Karte in Bewegung nur einen kleinen Teil, und das vollständige Bild folgt, sobald
  sie ruht.

Die [Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#maps) reichen bis
100 Millionen Zeilen.

## Gesten

Es gibt zwei Sätze von Gesten. Beide haben dieselben Aktionen, und du kannst jede Geste ändern. Wie,
erklärt [Gesten](/guides/gestures/).

::code{name="gestures"}

| Aktion | `charts`, der Standard | `maps` |
| --- | --- | --- |
| In einen Bereich zoomen | Ziehen | `Umschalt` + ziehen |
| Zoomen | `Strg` + Mausrad | Mausrad, Doppelklick |
| Karte verschieben | Mit der mittleren Taste ziehen | Ziehen |
| Drehen und neigen | `Strg` + ziehen | `Strg` + ziehen, mit der mittleren Taste ziehen |
| Mit einem Rechteck auswählen | Rechts ziehen | Rechts ziehen |
| Mit einem Lasso auswählen | `Leertaste` + rechts ziehen | `Leertaste` + rechts ziehen |
| Zur Auswahl hinzufügen | `Strg` + rechts ziehen | `Strg` + rechts ziehen |
| Eine Entfernung messen | `Umschalt` + rechts ziehen | `Umschalt` + rechts ziehen |
| Die Werte einer Zeile zeigen | `Umschalt` + bewegen | Bewegen |
| Eine Zeile markieren | Doppelklick | `Umschalt` + Doppelklick |
| Größe von Punkten und Linien | Mausrad | `Strg` + Mausrad |
| Einen Zoom zurücknehmen | Mittelklick, `Q` | Mittelklick, `Q` |
| Norden nach oben | `N` | `N` |
| Auswahl aufheben | `Esc` | `Esc` |
| Ein Finger | In einen Bereich zoomen | Karte verschieben, doppelt tippen zoomt |
| Halten, dann ziehen | Auswählen | Auswählen |
| Zwei Finger | Zoomen, verschieben und drehen | Zoomen, verschieben und drehen |

Um den Satz zu wechseln, entferne mit `dispose`, was `plot.use` geliefert hat, und nimm einen anderen.
Ansicht und Auswahl bleiben.

Das Mausrad fragt nach einer anderen Größe, und deine App entscheidet:

::code{name="gestures-2"}

## Hover, Auswahl und Messen

`hoverchange` meldet die nächste Zeile in `point`, ihre Ebene in `layerId` und in `stackCount`, wie
viele Punkte sich ihren Pixel teilen. Ist nichts in der Nähe, kommt `null`. Daraus zeichnest du deinen
Tooltip.

Ein Rechteck oder Lasso wählt jede Zeile aus, deren Zeichen es berührt, auch einen Weg, der es nur
kreuzt. `selectionchange`, `selectRectangle`, `selectLasso`, ihre Fassungen mit `Async` und die Option
`selectedSourceIndices` funktionieren wie beim Streudiagramm. Bereiche gibst du in Grad oder Pixeln an:

::code{name="hover"}

Ein Gebiet über den 180. Längengrad endet jenseits von 180: `{ min: 170, max: 190 }`.

Beim Messen meldet `measurementchange` die Meter am Boden und die Richtung. `measureMapDistance`,
`measureMapBearing` und `moveMapPosition` rechnen dasselbe ohne Diagramm.

## Pins, Legende und Einblendungen

`createDefaultMapOverlays()` zeichnet Rahmen, Lassos, Entfernungen, Pins und am Rand Pfeile zu
ausgewählten Zeilen außerhalb des Bildes. `kinds` schränkt ein, was es zeichnet, und
`formatMeasurement` ändert den Text einer Entfernung.

`markers` setzt Pins. Die Liste gehört deiner App:

::code{name="pins"}

`plot.commands.getLegend()` liefert Namen und Farbe jeder Ebene, oder jeder Reihe darin.

## Filter und verknüpfte Diagramme

`createMapClientDataView({ columns })` filtert, berechnet und gestaltet Zeilen im Browser, wie unter
[Filter, berechnete Felder und Aussehen](/guides/filter-and-style/) beschrieben. `series` ist dort ein
eigenes Feld. Die Angabe `size` setzt den Radius von Punkten, oder auf einer Karte ohne `point`-Ebene
die Breite der Linien.

::code{name="filters"}

Eine Regel für das Aussehen färbt jeden Weg nach seiner Höhe:

::code{name="style"}

Eine ausgefilterte Zeile unterbricht ihren Weg. `connectGaps: true` an der Ebene zieht ihn hindurch.
Die Arrays der Datenansicht dürfen sich nicht ändern, solange sie benutzt wird.

Mit einer Datenansicht verbindet `createPlotLink` die Karte mit den anderen Diagrammen derselben Zeilen:
Wähl ein Gebiet auf der Karte aus, und ein Histogramm zeigt nur dessen Zeilen. Mehr dazu unter
[Verknüpfte Diagramme](/guides/linked-plots/). `sharedGpu` teilt ein Gerät zwischen ihnen.

## Live-Daten

`createMapStreamingPlot` zeigt das erste Paket sofort und hängt den Rest an. Es nimmt die Pakete eines
[Streudiagramms mit Live-Daten](/guides/streaming/) und die `spec` einer Karte:

::code{name="live"}

Neue Punkte, Wege und Richtungen liegen über den anderen, bis einige Sekunden lang nichts mehr ankommt. Danach
entspricht das Bild dem einer Karte mit denselben Zeilen.

Lass verborgene Zeilen in den Paketen weg, denn ein Live-Diagramm nimmt keine `activeMask`. Ohne
`viewport` und ohne `basemap` wächst die Ansicht mit den Zeilen. Sonst bleibt sie stehen, und
`viewportPolicy: 'expand'` lässt sie folgen, siehe
[Neuen Zeilen folgen](/guides/streaming/#neuen-zeilen-folgen).

## Eine andere Kartenbibliothek nutzen

Eine Karte für den Hintergrund ist ein kleines Objekt. Das Diagramm schickt ihr jede Ansicht und
zeichnet mit der Ansicht, die sie tatsächlich zeigt:

::code{name="use"}

Die Karte muss Kacheln in Web Mercator nutzen. Zählt ihre Zoomstufe Kacheln mit 256 Pixeln, zieh 1 ab.
Eine Karte mit eigener Kamera, etwa ein Globus, übergibt in `getCamera` auch ihre Matrizen, siehe die
Typen `MapCameraState` und `MapGlobeMatrices`. Ein paar eigene Zeilen, etwa ein SVG mit Küstenlinien,
gehen genauso.

## Nicht enthalten

Heatmaps, Gruppen und gefüllte Flächen gibt es auf Karten noch nicht.
