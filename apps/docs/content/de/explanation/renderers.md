---
title: WebGPU und WebGL2
description: Auf welchem Weg ein Diagramm zeichnet, wie es sich entscheidet, und wann du selbst entscheiden solltest.
source: 2d093149ebf1
---

Browser bieten zwei Wege zur Grafikkarte.
[**WebGL2**](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext) läuft seit
Jahren in jedem aktuellen Browser.
[**WebGPU**](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) ist neuer, kann auf der
Grafikkarte auch rechnen und ist nicht überall verfügbar. Die Bibliothek beherrscht beide, und alle
Funktionen gibt es mit beiden.

## Die automatische Wahl

`renderer: 'auto'` ist der Standard. Er nimmt WebGPU und wechselt in diesen Fällen zu WebGL2:

- Der Browser hat kein WebGPU, oder es startet nicht.
- WebGPU liefe nur auf dem Prozessor, WebGL2 aber auf der Grafikkarte.

So erfährst du, was gewählt wurde:

::code{name="which"}

Die Wahl fällt einmal, wenn das Diagramm entsteht. Um sie zu ändern, leg ein neues Diagramm an.

## Selbst wählen

::code{name="choose"}

`'webgpu'` und `'webgl2'` sind streng: Geht es nicht, schlägt das Anlegen fehl. Das hilft in Tests,
oder wenn du gemessen hast, dass eines der beiden für deine Nutzer schneller ist. Geht mit `'auto'`
keines, wird das Promise mit einem `AggregateError` abgelehnt, der beide Gründe enthält.

Eine Tabelle zeichnet Text auf ein normales Canvas. Sie braucht keines von beiden, kennt kein
`renderer`, und `plot.renderer` ist `'canvas2d'`.

## Unterschiede

| | WebGPU | WebGL2 |
| --- | --- | --- |
| Browser | Aktuelles Chrome und Edge, Safari ab macOS 26 und iOS 26, Firefox je nach System ([Liste](https://caniuse.com/webgpu)) | Alle aktuellen ([Liste](https://caniuse.com/webgl2)) |
| Seite | Nur [über HTTPS und auf `localhost`](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts) | Jede |
| Mehrere Diagramme | Können sich [ein Gerät](/guides/linked-plots/#eine-grafikkarte-gemeinsam-nutzen) und ihre Spalten teilen | Jedes hat ein eigenes |
| Rechtecke und Lassos im Hintergrund | Auf der Grafikkarte, bei Streudiagrammen ab 100.000 Zeilen | In kleinen Schritten auf dem Prozessor |

Alle Diagramme sehen mit beiden gleich aus. Geglättete Kanten können minimal abweichen, ebenso Farben aus einer Regel,
und zwar um eine von 256 Stufen. Bei mehr als einer Million Zeilen, die nach X sortiert sind und eigene Farben
haben, sind die Punkte [ganz oben](/guides/scatter/#was-dich-bei-vielen-punkten-erwartet) dieselben, aber dazwischen
können andere durchscheinen.

## Wer was macht

Die Grafikkarte zeichnet jedes Diagramm außer Tabellen und übernimmt, was sie mit den Zeilen erledigen kann, die sie
schon hat. Der Prozessor macht alles, dessen Ergebnis die Seite sofort braucht. Er rechnet in WebAssembly, ab etwa
einer Million Zeilen mit [allen Kernen](/guides/speed/#alle-prozessorkerne-nutzen).

| Diagramm | Grafikkarte | Prozessor |
| --- | --- | --- |
| Streudiagramm | Lässt Punkte weg, die andere verdecken, und mischt Farben, Größen und Formen aus Regeln. Mit WebGPU auch Rechtecke und Lassos im Hintergrund, ab 100.000 Zeilen | Hover, blockierende Auswahl |
| Dichtebild eines Streudiagramms | Zählt mit WebGPU die Punkte pro Pixel. Mit WebGL2 nur, wenn nicht alle Kerne die Zeilen lesen können | Zählt sonst, und ohne Grafikkarte immer |
| Heatmap, Blasen | Zählt mit WebGPU ab etwa einer Million Zeilen | Zählt sonst |
| Linien | Zeichnet nur | Findet pro Pixelspalte den kleinsten und größten Wert, was andere Linien verdecken, und die Styles von dem, was zu sehen ist |
| Karte | Zeichnet nur | Findet, was im Bild ist und was andere verdecken, und die Styles von dem, was zu sehen ist |
| Histogramm | Zählt mit WebGPU ab etwa 4 Millionen Zeilen | Zählt sonst. Auch bei Balken mit vielen Farben oder wenn die Spalte ein oder zwei Bytes pro Wert hat und alle Kerne sie lesen können |
| Parallelkoordinaten | Zählt mit WebGPU ab 200.000 Zeilen Linien und ihre Farben, findet ab 100.000 die Linie unter dem Zeiger und ab einer Million die Zeilen eines Brushs | Macht das alles sonst |
| Tabelle | Nichts | Alles, auf einem normalen Canvas |

Das sind die Gründe:

- **Filter, Formeln und Sortieren** laufen immer auf dem Prozessor. Hover, Auswahl, Tabellen und dein eigener Code
  brauchen die sichtbaren Zeilen sofort, und eine Antwort der Grafikkarte kommt erst mit einem der nächsten Bilder.
  Shader rechnen außerdem höchstens mit [32-Bit-Zahlen](https://www.w3.org/TR/WGSL/#floating-point-types), Formeln
  dagegen mit 64 Bit wie JavaScript. Eine Ausnahme sind Farben aus Regeln. Sie haben nur 256 Stufen, deshalb rechnet
  die Grafikkarte sie dort selbst aus, wo das genau genug ist.
- **Zählen** lohnt sich auf der Grafikkarte, wenn die Zeilen schon dort sind und nur wenige Zahlen zurückkommen. Bei
  weniger Zeilen ist der Prozessor fertig, bevor die Antwort da wäre.
- **Linien und Karten** brauchen für ein Bild nur wenige der Zeilen. Zusammenfassungen und eine räumliche Ordnung
  führen den Prozessor in wenigen Millisekunden dorthin, während eine Grafikkarte jedes Mal alle Zeilen lesen müsste.

Fehlt etwas davon, bleiben die Zahlen gleich, und nur das Tempo ändert sich:

| Ohne | Was passiert |
| --- | --- |
| WebGPU | WebGL2 zeichnet dasselbe, und der Prozessor zählt und wählt aus |
| Grafikkarte | Der Browser zeichnet mit dem Prozessor. Die Diagramme merken das und zeichnen weniger auf einmal, siehe [Geschwindigkeit](/guides/speed/#wird-die-grafikkarte-überhaupt-genutzt) |
| Gemeinsamen Speicher | Ein Kern macht die Arbeit des Prozessors, in kleinen Schritten zwischen zwei Bildern |
| WebAssembly | JavaScript übernimmt |

## Wer zählt

Unabhängig davon entscheidet `aggregationBackend`, wer die Balken eines Histogramms zählt:

- `'auto'`, der Standard, nimmt [WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly)
  und sonst JavaScript. Mit WebGPU zählt ab etwa 4 Millionen Zeilen die Grafikkarte.
- `'rust-wasm'` bleibt immer auf dem Prozessor, mit WebAssembly.
- `'typescript'` nimmt immer JavaScript, zum Beispiel wenn deine Sicherheitsregeln WebAssembly
  verbieten.

Alle liefern dieselben Zahlen. `plot.getDiagnostics().aggregationBackend` sagt, ob WebAssembly in diesem
Browser funktioniert.

## Wenn die Grafikkarte verloren geht

Ein neuer Treiber, ein Laptop im Ruhezustand oder zu wenig Speicher können dem Browser die
Grafikkarte wegnehmen. Die Diagramme melden das mit `contextlost` und zeichnen nach
`contextrestored` wieder:

::code{name="lost"}

Ist die Grafikkarte wieder weg, bevor das Diagramm ein Bild hat, versucht es das dreimal hintereinander. Danach
meldet `renderstatechange` den Zustand `error`.

## Was es braucht

- WebGL2 oder WebGPU, außer für Tabellen. Browser ohne beides, etwa von vor 2021, werden nicht
  unterstützt.
- Ein Element mit einer Höhe. Ohne sie gibt es keine Fläche zum Zeichnen.
- Wenn deine Seite eine Content Security Policy setzt, braucht WebAssembly
  [`'wasm-unsafe-eval'`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
  in `script-src`. Ohne das zählt JavaScript.
