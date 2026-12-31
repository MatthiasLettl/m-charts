---
title: Tabellen
description: Scrolle, sortiere, wähle aus und zoome in Hunderten Millionen Zeilen, mit den Gesten und Verknüpfungen der Diagramme.
source: 4a8b91c3dfd5
---

`createTablePlot` zeigt Zeilen und Spalten mit den Werten der anderen Diagramme. Datenformat, Gesten,
Befehle und Ereignisse sind dieselben, und auch mit Hunderten Millionen Zeilen bleibt es flüssig. Zoom heraus,
bis alle Zeilen passen, und der Text wird zu Balken und Farben.

Dieses Beispiel nutzt die [Zellauswahl](#auswählen-und-kopieren). Zieh über einige
Strecken und Fahrpreise und kopiere sie mit `Strg+C` oder `⌘C`. Mit den Kästchen
wählst du ganze Fahrten aus.

::example{name="table"}

Die Tabelle zeichnet ihre Zeilen auf ein Canvas. Sie braucht weder WebGPU noch WebGL2 und hat keine
Option `renderer`. Der Kopf besteht aus normalen Elementen, deshalb passen deine Knöpfe und Filter
hinein. Das Element braucht eine Höhe. Ohne `spec` zeigt die Tabelle jede Spalte.

## Daten

| Spalte | Bedeutung |
| --- | --- |
| `values` | Ein Array pro Spalte: Zahlen, große Ganzzahlen, Texte, Wahrheitswerte oder `null` für fehlende Werte. |
| `ids` | Optional eine ID pro Zeile. |
| `axisByColumn` | Was codierte Zahlen bedeuten, etwa Zeitpunkte und Codes von Kategorien. Dieselben Beschreibungen wie in den Spalten eines Streudiagramms. |
| `color` mit `colorFormat`, `opacity` | Optional das Aussehen einzelner Zeilen, wie in den anderen Diagrammen. |
| `rowCount` | Standardmäßig die Länge der ersten Spalte. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` | Wie beim [Streudiagramm](/guides/scatter/#daten). |

Die Tabelle liest deine Arrays und kopiert oder ändert sie nie. Zeile 5 ist in jedem Diagramm mit
diesen Arrays dieselbe. `createTableColumns(columns)` macht aus den Spalten eines Streudiagramms, eines
Liniendiagramms oder einer Karte die einer Tabelle.

**Zeiten** sind Nanosekunden seit 1970, zum Beispiel in einem `BigInt64Array` mit
`kind: 'datetime-ns'`. Die Tabelle zeigt sie in UTC, oder so, wie `format` es sagt:

::code{name="data"}

Codierte Zeiten und Kategorien mit einem Eintrag in `axisByColumn` brauchen kein `kind`. `format` und
`cellStyle` bekommen dann den entschlüsselten Wert.

Nimm lieber typisierte Arrays, und Codes statt sich wiederholender Texte. Beides braucht weniger
Speicher und sortiert schneller. Für neue Daten übergibst du `plot.update({ columns })` ein neues
`columns`-Objekt. Entfernst du Zeilen, rücken die späteren auf. Übergib dann auch die neuen
`selectedSourceIndices` und `selectedCellRanges`.

## Spalten

| Einstellung | Standard | Wirkung |
| --- | --- | --- |
| `key` | | Die Spalte in `values`. |
| `id` | `key` | Ihr Name in Befehlen und Ereignissen. |
| `label`, `unit` | der Titel in `axisByColumn`, oder `key` | Text im Kopf. |
| `format` | nach Art des Werts | `(value, row) => string` |
| `kind` | wird erkannt | `'numeric'`, `'datetime-ns'`, `'boolean'` oder `'categorical'`, das auch freien Text umfasst. |
| `align` | Zahlen rechts | `'left'`, `'center'` oder `'right'` |
| `width`, `minWidth`, `maxWidth` | passt zum Inhalt, `48`, keine | In CSS-Pixeln. |
| `pinned` | `false` | Steht vorn und bleibt stehen, während die anderen scrollen. |
| `bar` | `false` | Ein Balken hinter der Zahl. `domain` bestimmt, wo er beginnt und endet. |
| `sortable` | `true` | `false` ignoriert Klicks auf den Kopf. |
| `font`, `cellStyle`, `render` | keine | Siehe unten. |

Angeheftete Spalten scrollen mit den anderen, wenn sie mehr als 60 % der Breite einnähmen, etwa auf
dem Handy.

`locale` bestimmt das Format der Zahlen und die Reihenfolge der Texte, standardmäßig `en`.

## Schriften und Farben

Die Tabelle nimmt Schrift und Textfarbe der Seite, und für Zahlen und Zeiten eine Schrift mit fester
Breite. Du kannst andere setzen: für die Tabelle, für Zahlen oder für eine Spalte. Der Kopf folgt
deinem CSS.

::code{name="fonts"}

Web-Schriften lädst du wie gewohnt in deiner Seite. Die Tabelle zeichnet neu, wenn sie da sind.

**Zeilen.** `columns.color` markiert Zeilen, zum Beispiel solche, die Aufmerksamkeit brauchen.
`rowColor` sagt, wie: `'mark'`, der Standard, ist ein Streifen am Anfang der Zeile, `'background'` ein
leichter Farbton, und `'text'` färbt den Text. Eine durchsichtige Farbe lässt eine Zeile, wie sie ist,
und eine `opacity` unter 1 lässt sie verblassen.

**Zellen.** `cellStyle` färbt einzelne Zellen:

::code{name="fonts-2"}

Es läuft für die sichtbaren Zellen in jedem Bild. Halte es also schnell. Drück nichts allein durch
Farbe aus.

## Eigene Elemente

`render` füllt in jeder sichtbaren Zeile ein Element der Seite: ein Symbol mit Tooltip, einen Knopf,
einen Link oder ein kleines Diagramm. Eine solche Spalte braucht eine `id`, aber keine Werte.

::code{name="elements"}

Wenige Elemente bedienen alle Zeilen. Beim Scrollen läuft `render` mit der nächsten Zeile erneut.
Ersetze also, was eine frühere Zeile hinterlassen hat. Eine zurückgegebene Funktion läuft davor. Klicks
auf Knöpfe und Links bleiben bei ihnen, alles andere im Element gehört den Gesten der Tabelle. Die
Übersicht blendet die Elemente aus.

`getHeaderSlot` liefert ein Element im Kopf einer Spalte, für Filter oder Menüs. Es bewegt sich mit der
Spalte:

::code{name="elements-2"}

`plot.overlayElement` liegt über den Zeilen. Das Ereignis `viewportrender` meldet nach jedem Bild, wo
Zeilen und Spalten sind, für Elemente, die ihnen folgen.

## Sortieren

Ein Klick auf den Kopf sortiert aufsteigend, dann absteigend, dann gar nicht mehr. `Umschalt` oder
`Strg` + Klick nimmt eine Spalte dazu.

::code{name="sort"}

Fehlende Werte stehen immer am Ende, und Zeilen mit demselben Wert behalten ihre Reihenfolge. Die ersten
Zeilen der neuen Reihenfolge erscheinen sofort, auch bei 100 Millionen Zeilen, denn die Tabelle sucht nur
die sichtbaren Zeilen, und andere erst beim Scrollen dorthin. Zuerst alle Zeilen sortiert sie, wenn eine Spalte
kein typisiertes Array ist oder mehr als 4.096 Kategorien hat, oder wenn die Seite kein WebAssembly
erlaubt. Das läuft in kleinen Schritten. Bis die neue Reihenfolge fertig ist, zeigt die Tabelle die alte,
und `isOrdering` in `getStateSnapshot()` ist `true`. Die Option `sort` setzt die erste Reihenfolge. Um die Ansicht in dieser Zeit
zurückzusetzen, nimm `commands.fitRows()`. Ein `viewport` in `update`, der die zuletzt gemeldete
Ansicht wiederholt, gilt als zurückgereicht und ändert nichts.

Soll ein Server sortieren, setz `sortable: false` für die Spalten, behandle den Klick auf den Kopf mit
`headerGestures: { click: 'event' }` selbst, und übergib die neuen `columns`.

## Spalten verschieben, anpassen, anheften und speichern

Ziehen am Kopf verschiebt die Spalte, Ziehen an seinem Rand ändert die Breite, und ein Doppelklick dort
passt sie dem Inhalt an. `columnlayoutchange` meldet das Ergebnis, und deine App speichert es, wo sie
will:

::code{name="move"}

Die Befehle `moveColumn`, `setColumnWidth`, `setColumnPinned`, `setColumnHidden`, `setColumnLayout` und
`fitColumn` tun dasselbe aus deinen eigenen Bedienelementen.

## Zoom und Übersicht

Ziehst du über Zeilen, füllen sie die Höhe, wie bei einem Zoom in ein Diagramm. Die anderen Zeilen
bleiben darüber und darunter, und du kannst zu ihnen scrollen. Zeilen werden nie höher als normal.
Ziehst du über wenige Zeilen in normaler Höhe, scrollt die Tabelle also nur dorthin. Neues
Sortieren geht zurück zur ersten Zeile und behält die Höhe. Die Aktion `isolate`
blendet die anderen Zeilen stattdessen aus, bis der Zoom zurückgenommen wird:
`gestures: { drag: 'isolate' }`. `zoomToRows()` macht dasselbe mit beliebigen Zeilen. Sollen länger nur
einige Zeilen bleiben, nimm einen [Filter](#filter-und-verknüpfte-diagramme).

`Strg` + Mausrad macht die Zeilen flacher oder höher. Unter 14 Pixeln ist in einer Zeile kein
Platz für Text. Zahlen werden dann zu Balken und Texte zu Farben. Teilen sich mehrere Zeilen eine
Bildschirmzeile, zeigt sie den Bereich ihrer Zahlen und wie oft jeder Text vorkommt. `showOverview()`
springt direkt dorthin, und `fitRows()` kommt zurück.

Eine sortierte Tabelle zeigt in der Übersicht, wie die anderen Spalten mit der sortierten
zusammenhängen.

Wie bei den anderen Diagrammen behält deine App die früheren Ansichten:

::code{name="zoom"}

Eine Ansicht hat `top`, die Position der ersten sichtbaren Zeile, `left` in Pixeln, `rowHeight` und
`rows`, die einzigen sichtbaren Zeilen, oder `null` für alle. Eine `rowHeight` von 0 zeigt alle Zeilen auf einmal, egal,
wie viele es später sind. Speichere sie statt der aktuellen Höhe, wenn eine Ansicht als Übersicht
zurückkommen soll.

## Gesten

Es gibt zwei Sätze von Gesten. Beide haben dieselben Aktionen, und du kannst jede Geste ändern. Wie,
erklärt [Gesten](/guides/gestures/).

::code{name="gestures"}

| Aktion | `charts`, der Standard | `tables` |
| --- | --- | --- |
| In Zeilen zoomen | Ziehen | `Umschalt` + ziehen |
| Zeilen auswählen | Rechts ziehen | Ziehen, rechts ziehen |
| Zeilen dazunehmen | `Strg` + rechts ziehen | `Strg` + ziehen, `Strg` + rechts ziehen |
| Eine Zeile, einen Bereich oder eine weitere auswählen | Klick, `Umschalt` + Klick, `Strg` + Klick | ebenso |
| Scrollen | Mausrad, mit der mittleren Taste ziehen, Scrollleisten | ebenso |
| Seitlich scrollen | `Umschalt` + Mausrad, oder ein Trackpad | ebenso |
| Flachere oder höhere Zeilen | `Strg` + Mausrad | ebenso |
| Eine Zeile hervorheben | `Umschalt` + bewegen | Bewegen |
| Einen Zoom zurücknehmen | Mittelklick, `Q` | ebenso |
| Auswahl aufheben | `Esc` | ebenso |
| Den Fokus bewegen | Pfeile, `Bild auf`, `Bild ab`, `Pos1`, `Ende` | ebenso |
| Mit der Tastatur auswählen | `Leertaste`, `Umschalt` + Pfeile, `Strg` + `A` | ebenso |
| Kopieren | `Strg` + `C` | ebenso |
| Ein Finger | Scrollen, tippen hebt hervor | Scrollen, tippen wählt aus |
| Halten, dann ziehen | Auswählen | Auswählen |
| Zwei Finger | Flachere oder höhere Zeilen | ebenso |

Steht der Fokus im Kopf, sortiert die Eingabetaste, `Alt` + Pfeile ändern die Breite, und `Alt` +
`Umschalt` + Pfeile verschieben die Spalte. Auf einem Mac wirkt `Cmd` wie `Strg`.

`headerGestures` und `checkboxGestures` ändern die Gesten dort.

## Hover, Menüs und Sprünge

`hoverchange` meldet die Zeile und die Zelle mit ihrem Text, ihrem Wert und ihrem Platz auf dem
Bildschirm. Ist nichts unter dem Zeiger, kommt `null`.

Zeilennummern sind in jedem Diagramm dieselben. Ein Hover in der Tabelle kann die Zeile also woanders
markieren, und umgekehrt:

::code{name="hover"}

Für ein eigenes Menü setzt du eine Geste auf `'event'` und fragst, was dort ist:

::code{name="hover-2"}

`scrollToRow({ sourceIndex })` holt eine Zeile ins Bild und markiert sie kurz, zum Beispiel den Punkt,
den jemand in einem Diagramm angeklickt hat. Es liefert `false`, wenn ein Filter oder ein Zoom die Zeile
verbirgt.

## Auswählen und kopieren

`selectionchange`, `selectRows`, `selectAll`, `clearSelection` und die Option `selectedSourceIndices`
nutzen die Zeilennummern der anderen Diagramme. Striche neben der Scrollleiste zeigen, wo die
ausgewählten Zeilen liegen.

`checkboxes: true` setzt ein Kästchen vor jede Zeile, und eines im Kopf für alle sichtbaren Zeilen. Die
Kästchen zeigen dieselbe Auswahl wie die Zeilen. Ein Klick nimmt eine Zeile dazu, Ziehen darüber
mehrere. Die Tabelle meldet, was ausgewählt ist. Aktionen wie Löschen oder Exportieren gehören deiner
App.

Du kannst die Zeilenauswahl von `Umschalt` + Klick auf eine beliebige Taste legen.
Hake zum Beispiel eine Zeile an, klicke für den Fokus auf eine andere Zelle und
drücke dann `Umschalt` + `Leertaste`. Die Tabelle wählt beide Zeilen und alle
Zeilen dazwischen in der aktuellen Reihenfolge aus.

::code{name="row-range-key"}

Das Kästchen, die Leertaste und der Anfang einer mit der Maus gezogenen Zeilenauswahl
setzen denselben Zeilenanker. Ein Fokusklick erhält ihn. Fehlt der Anker oder ist
er ausgeblendet, beginnt die Auswahl bei der fokussierten Zeile. Mit
`kind: 'append'` behältst du die zuvor ausgewählten Zeilen. Beide Voreinstellungen
lassen die Tastenbelegung für diese Aktion offen.

### Zellen

Für einzelne Werte ergänzt du eine der beiden Voreinstellungen um `TABLE_CELL_GESTURES`.
Du kannst jeden Eintrag überschreiben oder auch nur `drag: 'select-cells'` und
`click: 'focus'` belegen.

::code{name="cell-gestures"}

| Aktion | Mit Zellgesten |
| --- | --- |
| Zelle fokussieren und beide Auswahlen behalten | Klicken oder tippen |
| Einen Block markieren | Mit links ziehen, auf dem Touchscreen halten und ziehen |
| Eine Zelle oder einen weiteren Block hinzufügen | `Strg` oder `⌘` + klicken oder ziehen |
| Den aktiven Block erweitern oder verkleinern | `Umschalt` + Pfeiltaste, Klick, Bild auf, Bild ab, Pos1 oder Ende |
| Zeilen auswählen | Mit rechts ziehen oder Kästchen nutzen |
| Ziehen abbrechen, dann Zell- und zuletzt Zeilenauswahl aufheben | `Esc`, ein Schritt pro Tastendruck |

Verschiebst du nur den Fokus, bleiben alle Blöcke erhalten. Die fokussierte Zelle
ist der neue Startpunkt. Der nächste Bereich mit `Umschalt` ersetzt die Auswahl.
Hältst du beim `Umschalt`-Klick zusätzlich `Strg` oder `⌘` gedrückt, kommt der Bereich dazu.

Gib die Zeilen wie bei `selectRows` an und ergänze die Spalten-IDs. Bei Positionen
zählen beide Enden mit. Beim Sortieren, Verschieben und Filtern behält ein Block
seine Quellzeilen und Spalten-IDs. `setFocusedCell` holt die Zelle in den sichtbaren
Bereich. Fehlt sie oder ist sie ausgeblendet, liefert der Befehl `false`. Mit
`null` löschst du den Fokus.

::code{name="cell-blocks"}

`cellselectionchange` und `onCellSelectionChange` melden alle Blöcke in `ranges`.
Du findest sie auch in `getStateSnapshot().selectedCellRanges`, kannst sie mit
`plot.update({ selectedCellRanges: ranges })` ohne Ereignis wiederherstellen und
mit `clearCellSelection()` entfernen. Zellgesten lassen die Zeilenauswahl, verknüpfte
Diagramme und `selectionchange` auch während des Ziehens unberührt.
`clearSelection()` hebt nur die Zeilenauswahl auf.

### Kopieren

`getSelectionText()` liefert Text mit Tabulatoren zwischen den Werten.
`copySelection()`, `Strg+C` und `⌘C` kopieren ihn in die Zwischenablage. Sind Zeilen
und Zellen markiert, zählt die letzte Auswahl in der Tabelle. Ein anderer Fokus
oder ein Update von einem verknüpften Diagramm ändert daran nichts. Mit
`target: 'cells'` oder `target: 'rows'` wählst du bei beiden Befehlen ausdrücklich
aus. Ohne Auswahl kopiert `copySelection()` beim Standard `'auto'` die fokussierte
Zelle als reinen Text mit allen Tabulatoren und Zeilenumbrüchen.
`getSelectionText()` liefert dann eine leere Zeichenkette.

Der Text übernimmt Reihenfolge und Formatierung der Tabelle. Er enthält die
ausgewählten Zeilen und Wertespalten, auch außerhalb des Bildausschnitts.
Ausgeblendetes fällt weg. Zwischen Blöcken bleiben unmarkierte Felder leer,
Überschneidungen kommen einmal vor. Wählst du von einer Fahrt nur die Strecke und
von einer anderen nur den Fahrpreis, erhältst du zwei Zeilen mit je einem leeren
Feld. `headers: true` ergänzt Namen und Einheiten. `maxRows` steht anfangs auf
100.000. Das Ereignis `copy` meldet die Zeilenzahl, eine Kürzung und den Erfolg.
Sind alle ausgewählten Werte ausgeblendet, bleibt die Zwischenablage unverändert.

## Filter und verknüpfte Diagramme

`createTableClientDataView({ columns })` filtert, berechnet und gestaltet die Zeilen, wie unter
[Filter, berechnete Felder und Aussehen](/guides/filter-and-style/) beschrieben:

::code{name="filters"}

Eine Regel für das Aussehen färbt ganze Zeilen, und `rowColor` sagt, wie:

::code{name="style"}

Mit einer Datenansicht verbindet `createPlotLink` die Tabelle mit den Diagrammen derselben Zeilen.
Ziehen über ein Histogramm filtert dann die Tabelle. Mit
`link.connect('table', plot, { filters: false })` markiert die Auswahl in der Tabelle nur Zeilen, ohne
die anderen in den Diagrammen auszublenden. Mehr dazu unter
[Verknüpfte Diagramme](/guides/linked-plots/).

Ein schneller Filter im Kopf ist ein Histogramm oder ein eigenes Eingabefeld in `getHeaderSlot`, das die
Datenansicht ändert. Die [Demo](https://m-charts.matthiaslettl.com/m-table) zeigt es.

## Live-Daten

::code{name="live"}

Das Folgen hält an, wenn jemand scrollt oder zoomt, nicht bei einer Auswahl.
`plot.streaming.setViewportFollowing(true)` setzt es fort und kehrt zu Zeilen in normaler Höhe zurück,
siehe [Neuen Zeilen folgen](/guides/streaming/#neuen-zeilen-folgen). In einer sortierten Tabelle reihen
sich neue Zeilen an ihrem Platz ein. Es gibt dann kein neuestes Ende, dem man folgen könnte. Lass
verborgene Zeilen in den Paketen weg, denn ein Live-Diagramm nimmt keine `activeMask`. Alle Pakete
codieren eine Spalte gleich, mit demselben Maßstab und Nullpunkt wie das erste. Nur neue Kategorien
dürfen dazukommen.

## Barrierefreiheit

Screenreader bekommen eine echte Tabelle mit den sichtbaren Zeilen, der Position jeder Zeile, der
Sortierung und der Auswahl. Die Tabelle nimmt den Tastaturfokus an, und alles außer dem freien
Platzieren beim Ziehen geht auch mit Tasten. Setz `label` auf den Namen der Tabelle und
`selectAllLabel` auf eine Übersetzung. Die Tasten folgen dem
[Muster für Raster](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) des W3C. Die Tabelle beachtet
[reduzierte Bewegung](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)
und hat größere Ziele für Finger.

## Wie sie schnell bleibt

- Die Tabelle fasst nur die sichtbaren Zeilen an. Beim Scrollen spielt ihre Zahl also keine Rolle.
- Nach dem Sortieren schätzt die Tabelle an einer Stichprobe, welche Werte zu sehen sind, und findet ihre
  Zeilen in einem Durchlauf. Die Idee stammt von
  [Floyd und Rivest](https://doi.org/10.1145/360680.360691) (1975). Eine Liste aller
  Zeilen in ihrer Reihenfolge folgt nur für die Übersicht, oder wenn du dir viele Stellen ansiehst. Ein Radixsort
  erstellt sie im Hintergrund. Ab etwa 500 Millionen Zeilen passt sie nicht mehr in den Speicher eines Browsers.
  Dann sucht die Tabelle weiter nur die sichtbaren Zeilen. Solange die sortierte Übersicht
  eine Stichprobe zeigt, können einzelne Zellmarkierungen fehlen. Beim Kopieren sind diese Zellen dabei.
- Die Zeilenauswahl braucht ein Bit pro Zeile. Zur Liste wird sie erst, wenn du `sourceIndices` liest. Die Markierungen
  neben der Bildlaufleiste entstehen aus Zählungen, auch in einer sortierten Tabelle.
- Ein Zellblock speichert seine Zeilen einmal für alle Spalten. Für wenige Zeilen genügt eine kurze Liste ihrer Nummern.
- Die Übersicht liest vorbereitete Zusammenfassungen von je 128 Zeilen, für jede Spalte. Sie entstehen
  im Hintergrund, sobald du herauszoomst, in höchstens 5 ms pro Bild.

Die [Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#tables) reichen
bis 100 Millionen Zeilen.

Die Übersicht folgt der Idee der [Table Lens](https://doi.org/10.1145/191666.191776) von Ramana Rao und
Stuart K. Card (1994). [HighTable](https://rednegra.net/blog/20260212-virtual-scroll/) beschreibt, wie
eine Scrollleiste mehr Zeilen abdecken kann, als ein Browser anordnen kann. Der Code von m-charts ist
eigenständig.

## Nicht enthalten

Die Tabelle bearbeitet keine Zellen, gruppiert keine Zeilen und lädt sie nicht von einem Server.
