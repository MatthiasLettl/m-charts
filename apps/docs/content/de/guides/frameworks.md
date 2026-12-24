---
title: React, Vue und Svelte
description: Nutze ein Diagramm in einer Komponente, gib ihm neue Daten, und räum es ohne Speicherlecks auf.
source: 0ddc73c1239d
---

Die Bibliothek kennt kein Framework. In jedem tust du dasselbe: Leg das Diagramm an, wenn es das Element
gibt, ruf bei Änderungen `update` auf und am Ende `dispose`.

Ein Diagramm entsteht asynchron, und eine Komponente kann in der Zwischenzeit verschwinden. Übergib
deshalb ein `signal`. Es bricht ein Diagramm ab, das noch nicht fertig ist.

## React

::code{name="react"}

- **Halte `columns` stabil.** Bau sie mit `useMemo` oder außerhalb der Komponente. Ein neues Objekt bei
  jedem Rendern lädt alle Zeilen neu hoch.
- **Reiche große Arrays nur an wenige Komponenten weiter.** Entwicklungsversionen von React
  [zeichnen geänderte Props auf](https://react.dev/reference/dev-tools/react-performance-tracks), für die
  Entwicklerwerkzeuge. Das kann bei Millionen Werten lange dauern.
- Im [Strict Mode](https://react.dev/reference/react/StrictMode) führt React jeden Effekt während der
  Entwicklung zweimal aus. Das ist hier dank `signal` in Ordnung.

## Vue

::code{name="vue"}

Halte auch die Spalten in einem
[`shallowRef`](https://vuejs.org/api/reactivity-advanced.html#shallowref). Ein normales `ref` würde jedes
Array einpacken.

## Svelte

::code{name="svelte"}

[`$state.raw`](https://svelte.dev/docs/svelte/$state#$state.raw) ist auch für die Spalten die richtige
Wahl.

## Teildiagramme, die kommen und gehen

Eine Aktualisierung behält den sichtbaren Bereich. Ein Teildiagramm mit einer neuen `id` hat deshalb noch
keinen Y-Bereich und bleibt leer. Wenn deine Teildiagramme wechseln, gib ihre Bereiche in derselben
Aktualisierung mit. In der React-Komponente oben ersetzt dieser Effekt den mit `update`:

::code{name="subplots"}

In Vue gehören dieselben Zeilen in `watch`. Linien funktionieren genauso mit `createDefaultLineViewport` und `calculateLineDomain`.

## Rendern auf dem Server

Der Import der Bibliothek auf einem Server ist unbedenklich. Ein Diagramm anzulegen braucht einen Browser.
Tu es deshalb in einem Effekt oder in `onMounted`, wie oben. In Next.js braucht die Komponente
[`'use client'`](https://nextjs.org/docs/app/api-reference/directives/use-client).

## Reines HTML

Ohne Bundler geht es mit einem CDN für Module wie [esm.sh](https://esm.sh):

::code{name="plain"}
