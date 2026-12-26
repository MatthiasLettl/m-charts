---
title: Quellcode kopieren
description: Nutze den TypeScript-Quellcode in deinem Projekt statt des npm-Pakets, zum Beispiel, um ihn zu ändern.
source: a653d2a976ec
---

Du kannst den Quellcode in dein Projekt kopieren, statt das Paket zu installieren. Das ist sinnvoll, wenn du
die Bibliothek selbst ändern willst oder deine Firma keine Pakete von npm erlaubt. Sonst nimm das Paket:
Updates kommen mit einem Befehl, und Bundler lassen weg, was du nicht nutzt.

Der Code steht unter der MIT-Lizenz. Behalte die Datei `LICENSE`, und `THIRD_PARTY_NOTICES.md` für den Teil
in WebAssembly und die Farben der Heatmap.

## Kopieren

Kopiere den ganzen Ordner
[`packages/m-charts/src`](https://github.com/MatthiasLettl/m-charts/tree/main/packages/m-charts/src). Seine
Teile importieren einander, und Bundler lassen die Diagramme weg, die du nicht nutzt.

Importiere dann aus der Kopie:

::code{name="import"}

## Einstellungen

- TypeScript braucht `module: "ESNext"` oder neuer, `moduleResolution: "bundler"` und `strict`.
- Die Dateien importieren einander mit `.js` am Ende, wie
  [TypeScript es beschreibt](https://www.typescriptlang.org/docs/handbook/modules/theory.html). Vite,
  esbuild und Rspack lösen das von allein auf.
- Bis TypeScript 7.0 installierst du `@webgpu/types` und nimmst es in `types` auf.
- Das WebAssembly-Modul steckt in einer TypeScript-Datei. Es muss nichts ausgeliefert werden.
- Die Ordner `react` enthalten kein React. Darin sind nur Helfer für Farbregeln.

## Aktualisieren

Notiere die Version, die du kopiert hast. Bei einem Update ersetzt du den ganzen Ordner und siehst in den
[Changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md).

Brauchst du eine Änderung, die auch anderen nützt, ist ein
[Issue](https://github.com/MatthiasLettl/m-charts/issues) willkommen.
