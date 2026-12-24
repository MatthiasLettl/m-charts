---
title: WebGPU und WebGL2
description: Auf welchem Weg ein Diagramm zeichnet, wie es sich entscheidet, und wann du selbst entscheiden solltest.
source: 7ddcd91d4c2d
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
| Streudiagramm mit über einer Million sichtbaren Punkten | Eine Stichprobe von einer Million | Alle, sobald die Ansicht stillsteht |
| Mehrere Diagramme | Können sich [ein Gerät](/guides/linked-plots/#eine-grafikkarte-gemeinsam-nutzen) und ihre Spalten teilen | Jedes hat ein eigenes |
| Rechtecke und Lassos im Hintergrund | Auf der Grafikkarte, bei Streudiagrammen ab 100.000 Zeilen | In kleinen Schritten auf dem Prozessor |
| Größte Zahl an Zeilen | Hängt vom Speicher ab | Auch von der größten Textur, meist über 200 Millionen |

Linien, Karten, Histogramme und parallele Koordinaten sehen gleich aus. Geglättete Kanten können
minimal abweichen.

## Wer zählt

Unabhängig davon entscheidet `aggregationBackend`, wer Balken, Blasen und Heatmaps zählt:

- `'auto'`, der Standard, nimmt WebAssembly und sonst JavaScript.
- `'typescript'` nimmt immer JavaScript, zum Beispiel wenn deine Sicherheitsregeln WebAssembly
  verbieten.

Beide liefern dieselben Zahlen. `plot.getDiagnostics().aggregationBackend` sagt, wer gezählt hat.

## Wenn die Grafikkarte verloren geht

Ein neuer Treiber, ein Laptop im Ruhezustand oder zu wenig Speicher können dem Browser die
Grafikkarte wegnehmen. Die Diagramme melden das mit `contextlost` und zeichnen nach
`contextrestored` wieder:

::code{name="lost"}

## Was es braucht

- WebGL2 oder WebGPU, außer für Tabellen. Browser ohne beides, etwa von vor 2021, werden nicht
  unterstützt.
- Ein Element mit einer Höhe. Ohne sie gibt es keine Fläche zum Zeichnen.
- Wenn deine Seite eine Content Security Policy setzt, braucht WebAssembly
  [`'wasm-unsafe-eval'`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
  in `script-src`. Ohne das zählt JavaScript.
