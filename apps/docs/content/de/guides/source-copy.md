---
title: Quellcode kopieren
description: Nutze den TypeScript-Quellcode in deinem Projekt statt des npm-Pakets, zum Beispiel, um ihn zu ändern.
source: 65b6afa83f9a
---

Du kannst den Quellcode in dein Projekt kopieren, statt das Paket zu installieren. Das ist sinnvoll, wenn du
die Bibliothek selbst ändern willst oder deine Firma keine Pakete von npm erlaubt. Sonst nimm das Paket:
Updates kommen mit einem Befehl, und Bundler lassen weg, was du nicht nutzt.

Der Code steht unter der MIT-Lizenz. Behalte die Datei `LICENSE`, und für den Teil in WebAssembly
`THIRD_PARTY_NOTICES.md`.

## Kopieren

Kopiere diese Ordner aus
[`packages/m-charts/src`](https://github.com/MatthiasLettl/m-charts/tree/main/packages/m-charts/src) und
lass sie zueinander an derselben Stelle:

| Für | Ordner |
| --- | --- |
| Alles | Den ganzen Ordner `src`. Das ist der einfachste Weg. |
| Immer | `index.ts`, `plots`, `plot-link`, `client-data-view`, `plot-engine`, `plot-engine-webgpu`, `xy-plot` |
| Pro Diagramm | `m-scatter`, `m-line`, `m-map`, `m-histogram` und `m-parallel`, jeweils mit dem Ordner `-webgpu`, und `m-table` |

Importiere dann aus der Kopie:

::code{name="import"}

`plots/index.ts` exportiert alle Diagramme. Lässt du eines weg, entferne seine Zeilen dort und in der
`index.ts` daneben.

## Einstellungen

- TypeScript braucht `module: "ESNext"` oder neuer, `moduleResolution: "bundler"` und `strict`.
- Die Dateien importieren einander mit `.js` am Ende, wie
  [TypeScript es beschreibt](https://www.typescriptlang.org/docs/handbook/modules/theory.html). Vite,
  esbuild und Rspack lösen das von allein auf.
- Bis TypeScript 7.0 installierst du `@webgpu/types` und nimmst es in `types` auf.
- Das WebAssembly-Modul steckt in einer TypeScript-Datei. Es muss nichts ausgeliefert werden.
- Die Ordner `react` enthalten kein React. Darin sind nur Helfer für Farbregeln.

## Aktualisieren

Notiere die Version, die du kopiert hast. Bei einem Update ersetzt du alle Ordner zusammen, denn sie
gehören zu einer Version, und siehst in den
[Changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md).

Brauchst du eine Änderung, die auch anderen nützt, ist ein
[Issue](https://github.com/MatthiasLettl/m-charts/issues) willkommen.
