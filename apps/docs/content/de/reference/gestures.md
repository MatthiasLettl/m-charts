---
title: Gesten
description: Alle Namen, Aktionen, Einstellungen und Standards der Gesten.
source: 0aa01578a566
---

Wie du sie nutzt, beschreibt [Gesten](/guides/gestures/). Was diese Seite über Streudiagramme sagt, gilt auch
für Linien.

## Namen

| Art | Namen |
| --- | --- |
| Ziehen | `drag` (linke Taste), `middle-drag`, `right-drag`, `touch-drag`, `touch-hold-drag` |
| Drücken | `click`, `double-click`, `middle-click`, `right-click`, `touch-tap`, `touch-double-tap` |
| Zwei Finger | `touch-pinch` |
| Zeiger | `move`, `wheel` |
| Tastatur | `key:` und der Wert von [`KeyboardEvent.key`](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/key) in Kleinbuchstaben, `key:space` für die Leertaste |

Ein Klick ist ein Druck, der sich höchstens 3 Pixel bewegt. Tun sowohl ein Klick als auch das Ziehen mit dieser
Taste etwas, wird das Ziehen abgebrochen, sobald sich der Druck als Klick herausstellt. Ein Doppelklick meldet
auch seine beiden Klicks, doppeltes Tippen auch das erste Tippen.

`rectangleBrushGestures`, `axisBrushGestures`, `referenceLineGestures` und der Navigator kommen vor `gestures`.
Ein Bereich für die linke Taste ohne Zusatztaste gehört auch zu `touch-drag`, außer du setzt `touch-drag`.

## Aktionen

Übergib den Namen. Aktionen mit Einstellungen nehmen auch ein Objekt, etwa
`{ action: 'zoom', axisMode: 'x' }`. `'event'` meldet die Geste nur, und `false` schaltet sie aus.

| Geste | Streudiagramm, Linien und Histogramm | Parallele Koordinaten |
| --- | --- | --- |
| Ziehen | `zoom`, `pan`, `select`, `measure`, `brush` | `zoom`, `pan`, `select`, `brush` |
| Drücken | `inspect`, `undo`, `clear`, und `marker` in Streudiagrammen und Linien | `inspect`, `undo`, `clear` |
| `wheel` | `adjust`, `zoom`, `pan` | `adjust`, `zoom`, `pan` |
| `touch-pinch` | `zoom`, `pan` | `zoom`, `pan` |
| `move` | `inspect` | `inspect` |
| Taste | `undo`, `clear`, `lasso` solange gehalten | `undo`, `clear`, `increase`, `decrease`, `reset` |

- `zoom` nimmt beim Ziehen `axisMode: 'auto' | 'x' | 'y' | 'xy'`. `auto`, der Standard, folgt der Richtung.
  Sonst nehmen `zoom` und `pan` `'x' | 'y' | 'xy'`. In parallelen Koordinaten ändern beide die nächste Achse.
- `zoom` mit zwei Fingern verschiebt auch. `pan` behält den Maßstab.
- `select` nimmt `kind: 'replace' | 'append'` und in Streudiagrammen und Histogrammen
  `shape: 'auto' | 'rectangle' | 'lasso'`. `auto` nimmt ein Lasso bei `mode: 'lasso'` oder solange die Taste für
  `lasso` gehalten wird.
- `brush` meldet den Bereich nur über die Brush-Ereignisse.
- `adjust` fragt nach einer anderen Punktgröße, Linienbreite, Balkenbreite oder Deckkraft der Linien.
- `undo` meldet in Streudiagrammen, Linien und Histogrammen `viewportundorequest`, den Verlauf führt deine App.
  Parallele Koordinaten nehmen den letzten Bereich einer Achse zurück.
- `inspect` mit einem Klick oder Tippen behält die Details bis zur nächsten Geste, die etwas tut. Höre auf
  `hoverchange`, bei parallelen Koordinaten auf `inspectionchange`.

## Standards

| Geste | Streudiagramm, Linien und Histogramm | Parallele Koordinaten |
| --- | --- | --- |
| `drag` | `zoom` | `zoom` |
| `shift+drag` | aus | wie `drag` |
| `alt+shift+drag` | `zoom` beider Achsen | wie `drag` |
| `right-drag` | `select` | `select` |
| `ctrl+right-drag` | `select`, `kind: 'append'` | `select`, `kind: 'append'` |
| `shift+right-drag` | `measure` | wie `right-drag` |
| `middle-drag`, `middle-click` | `pan`, `undo` (mit `Umschalt` aus) | `pan`, `undo` |
| `double-click` | `marker` in Streudiagrammen und Linien | aus |
| `shift+move` | `inspect` | `inspect` |
| `wheel` | `adjust` | aus |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` beider Achsen, y, x | aus |
| `key:q` | `undo` | aus |
| `key:escape` | `clear` | `clear` |
| `key:space` | `lasso` | aus |
| `key:.` `key:+` / `key:,` `key:-` / `key:0` | aus | `increase` / `decrease` / `reset` |
| `touch-drag` | `zoom` | `zoom` |
| `touch-pinch` | `zoom` | `zoom` |
| `touch-tap` | `inspect` | `inspect` |
| `touch-hold-drag` | `select` | `select` |
| `touch-double-tap` | `undo` | `undo` |

`click`, `right-click` und alles andere sind aus.

## Karten

Eine Karte hat einen Maßstab für beide Richtungen, deshalb nimmt `zoom` kein `axisMode`. Es gelten die Standards
eines Streudiagramms, außer hier:

| Geste | `preset: 'charts'`, der Standard | `preset: 'maps'` |
| --- | --- | --- |
| `drag` | `zoom` | `pan` |
| `shift+drag` | aus | `zoom` |
| `alt+shift+drag` | `zoom` | aus |
| `ctrl+drag` | `rotate` | `rotate` |
| `middle-drag` | `pan` | `rotate` |
| `wheel` | `adjust` | `zoom` |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` | `adjust` |
| `move`, `shift+move` | aus, `inspect` | `inspect` |
| `double-click`, `shift+double-click` | `marker` | `zoom`, `marker` |
| `touch-drag`, `touch-double-tap` | `zoom`, `undo` | `pan`, `zoom` |
| `key:n` | `north` | `north` |

- `rotate` dreht die Karte beim seitlichen Ziehen und neigt sie beim Ziehen nach oben und unten. Mit zwei Fingern
  dreht sie sich mit und neigt sich, wenn sich beide nach oben oder unten bewegen.
- `zoom` mit einem Druck verdoppelt dort den Maßstab.
- `north` dreht die Karte zurück und legt sie flach.

`MAP_GESTURES` enthält beide Voreinstellungen.

## Tabellen

| Geste | Aktionen in den Zeilen |
| --- | --- |
| Ziehen | `zoom`, `isolate`, `select`, `select-cells`, `scroll`, `brush` |
| Drücken | `select`, `select-cells`, `focus`, `inspect`, `undo`, `clear` |
| `wheel` | `scroll`, `zoom` |
| `touch-pinch` | `zoom` |
| `move` | `inspect` |
| Taste | `move`, `select`, `toggle`, `select-all`, `copy`, `undo`, `clear`, und mit dem Fokus im Kopf `sort`, `resize`, `reorder` |

- `zoom` füllt beim Ziehen die Höhe mit diesen Zeilen, und die anderen bleiben darüber und darunter. Mit
  Mausrad oder zwei Fingern ändert es die Höhe der Zeilen.
- `isolate` zeigt nur diese Zeilen, bis der Zoom zurückgenommen wird.
- `select` wählt die angeklickte Zeile, bei einer Taste die fokussierte Zeile. Für eine
  einzelne Zeile nimmt `kind` die Werte `'replace'` (Standard), `'append'` oder `'toggle'`.
  Mit `range: true` wählen beide Gesten vom selben Zeilenanker bis einschließlich der Zielzeile
  aus. Der Bereich ersetzt die Auswahl, außer bei `kind: 'append'`. Eine Taste braucht den Fokus im Tabellenkörper.
- `focus` verschiebt den Fokus und erhält die Auswahl. `select-cells` markiert eine Zelle oder
  einen Block. Es nimmt `kind: 'replace' | 'append'`. Ein Druck mit `range: true` ändert den aktiven Block.
  Hast du nur den Fokus verschoben, beginnt dort ein neuer Bereich und `kind` bestimmt, ob er hinzukommt.
- `scroll` mit dem Mausrad nimmt `axis: 'x' | 'y'`.
- `move` nimmt `to`, etwa `'down'` oder `'last-row'`, und `extend: true`, um dabei auszuwählen.
  Der Standard ist `target: 'rows'`. Mit `target: 'cells'` änderst du den aktiven Block.
  Hast du nur den Fokus verschoben, beginnt dort ein neuer Block und ersetzt die Auswahl.
- `headerGestures` ändert den Kopf, wo ein Druck `sort` und Ziehen `reorder` oder `scroll` auslösen kann.
  `checkboxGestures` ändert die Kästchen vor den Zeilen.
- Im Ereignis `gesture` ist `plotId` die ID der Spalte. `getCellAtPoint(point)` liefert die Zelle.

Der [Abschnitt über Gesten in Tabellen](/guides/tables/#gesten) listet die Standards beider Voreinstellungen auf.
`TABLE_GESTURES`, `TABLE_HEADER_GESTURES` und `TABLE_CHECKBOX_GESTURES` enthalten sie.
Mit `gestures: TABLE_CELL_GESTURES` ergänzt du beide Voreinstellungen um die [Zellauswahl](/guides/tables/#auswählen-und-kopieren).

## Das Ereignis

Eine Geste auf `'event'` meldet `gesture` mit diesem Inhalt. Beim Ziehen kommen `start`, `preview`, dann `commit`
oder `cancel`. Zwei Finger kennen kein `cancel`: Was sie getan haben, bleibt. Alle anderen melden `commit`.

::api{name="PlotGestureEvent"}
