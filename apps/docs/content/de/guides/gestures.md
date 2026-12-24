---
title: Gesten
description: Ordne jede Geste mit Maus, Tastatur und Fingern einer Aktion, deinem eigenen Code oder nichts zu.
source: 618254cee76b
---

Die Standardgesten machen aus Bewegungen Befehle. Die Option `gestures` entscheidet für jede Geste, ob
sie eine Aktion ausführt, nur ein Ereignis meldet oder nichts tut.

::example{name="gestures"}

Gesten, die du weglässt, behalten ihren Standard. Die [Referenz](/reference/gestures/) listet alle
Namen, Aktionen und Standards auf. Karten und Tabellen haben außerdem eine
[Voreinstellung](#voreinstellungen-für-karten-und-tabellen) mit den Gesten, die man von anderen Karten
und Tabellen kennt.

## In deiner App reagieren

Eine Geste auf `'event'` meldet `gesture` und ändert nichts im Diagramm. Das hier öffnet mit einem Klick
eine Zeile:

::code{name="click"}

Eigene Gesten können dasselbe Ereignis mit `plot.commands.emitGesture` melden.

## Zusatztasten

Stell `alt+`, `ctrl+`, `meta+` oder `shift+` vor einen Namen: `'ctrl+wheel'`, `'alt+shift+drag'`. Der
Eintrag mit den meisten gehaltenen Tasten gewinnt. `'drag'` gilt also auch mit `Alt`, solange für
`'alt+drag'` nichts gesetzt ist. Einen Standard mit Zusatztasten änderst du mit ihnen im Namen:
`'shift+move'`, nicht `move`.

Tasten heißen `'key:f'`, `'key:escape'` oder `'key:space'`. Sie wirken nur mit genau den Tasten `Alt`,
`Strg` und `Meta`, die sie nennen. `'key:f'` überlässt `Strg+F` also dem Browser. Sie brauchen den
Tastaturfokus im Diagramm. Setz dafür `host.tabIndex = 0`, und ruf `host.focus()` auf, wenn das Diagramm
die Tasten bekommen soll. Keine Taste reagiert, während jemand in ein Formularfeld tippt.

## Voreinstellungen für Karten und Tabellen

Standardmäßig funktionieren Karten und Tabellen wie die anderen Diagramme. So passt eine Gewohnheit für
alles. `preset` wechselt zu den Gesten, die für sie üblich sind:

::code{name="presets"}

`gestures` ändert einzelne Einträge in beiden Voreinstellungen.

## Finger

Ein Finger zoomt in einen Bereich, zwei zoomen und verschieben, Tippen zeigt Details, und wer 0,4
Sekunden hält und dann zieht, wählt aus. In einer Tabelle scrollt ein Finger. Finger nutzen dieselben
Befehle und Ereignisse wie die Maus. Du brauchst also keinen zweiten Weg. Griffe sind für Finger größer.
Ein Stift verhält sich wie eine Maus.

## Die Seite an einem Diagramm vorbeiscrollen

Standardmäßig nimmt ein Diagramm jedes Wischen an. In einer Seite, die scrollt, setzt du `pageScroll`:

::code{name="scroll"}

Senkrechtes Wischen scrollt dann die Seite, und ein Finger zieht seitwärts oder nach kurzem Halten. In
parallelen Koordinaten, wo man senkrecht zieht, zieht ein Finger nur nach dem Halten. Dort zoomst du mit
zwei Fingern.

Eine ausgeschaltete Geste überlässt die Berührung der Seite. Mit `'touch-drag': false` scrollt ein
Finger immer. Eigene Elemente über dem Diagramm mit
[`touch-action: none`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/touch-action)
halten die Seite trotzdem auf. Nimm für sie `touch-action: var(--m-charts-touch-action, none)`.

## Knöpfe über einem Diagramm

Die Gesten hören auf das Element um den Host, damit Tooltips daneben nicht im Weg sind. Für Knöpfe über
dem Diagramm, etwa eine Legende, übergibst du `inputElement: host`. Klicks darauf lassen die Gesten dann
in Ruhe. Karten, parallele Koordinaten und Tabellen hören von Anfang an auf den Host.
