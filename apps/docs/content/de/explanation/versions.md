---
title: Was bleibt und was dir gehört
description: Was die Bibliothek tut, was deine App tut, und worauf du dich in neuen Versionen verlassen kannst.
source: 21d31e42c72a
---

## Diagramm, kein Dashboard

m-charts übernimmt den Teil, der sich nur schwer schnell machen lässt: zeichnen, zählen, zoomen,
auswählen und filtern. Alles, was dein Design trägt oder deine Daten kennt, bleibt in deiner App:

| m-charts | Deine App |
| --- | --- |
| Zeichnen, zoomen, verschieben, untersuchen, auswählen | Daten laden und entscheiden, welche Diagramme es gibt |
| Balken, Blasen und Dichte zählen | Titel, Legenden, Tooltips und Menüs |
| Im Browser filtern, rechnen und einfärben | Die Bedienung dafür |
| Die Auswahl mehrerer Diagramme kombinieren | Rückgängig, Adresse, Speichern, Export |
| Standardgesten und Achsen, die du ersetzen kannst | Was eine Geste bedeutet |

Das passt gut, wenn du viele Zeilen hast, dein eigenes Design willst oder darauf reagierst, was
Menschen in einem Diagramm tun. Für ein paar hundert Werte und ein fertiges Aussehen macht eine
Bibliothek wie [Chart.js](https://www.chartjs.org) oder [ECharts](https://echarts.apache.org) weniger
Arbeit. Für Tortendiagramme, Ablaufdiagramme und 3D-Flächen brauchst du ohnehin eine andere.

## Vier Wege, mit einem Diagramm zu sprechen

- **`plot.update(options)`** setzt Zustand aus deiner App, ohne ihn als Ereignis zu melden.
  [Parallele Koordinaten](/explanation/rows-and-selections/#dein-zustand-gewinnt) sind die Ausnahme.
- **`plot.commands`** tut, was eine Geste täte, und meldet deren Ereignisse.
- **`plot.on(event, listener)`** sagt dir, was passiert ist. Es liefert eine Funktion zurück, die das
  Zuhören beendet.
- **`plot.use(binding)`** ergänzt Gesten oder Achsen. Es liefert ein Objekt mit `dispose()`.

`plot.dispose()` entfernt alles auf einmal.

## Worauf du dich verlassen kannst

Versionen folgen [Semantic Versioning](https://semver.org). Innerhalb von 1.x gilt:

- Optionen, Befehle, Ereignisse und exportierte Namen kommen dazu. Sie werden nie entfernt oder
  umbenannt.
- Was optional war, wird nicht zur Pflicht.
- Alte Namen, etwa die mit `Fast`, funktionieren weiter.

Das hier darf sich in einer kleinen Version ändern, und der
[Changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md) nennt es:

- Einzelheiten des Bildes, etwa die Glättung oder welche Punkte gezeichnet werden, wenn es zu viele
  sind.
- Standardwerte, wenn ein neuer für die meisten besser ist.
- Interfaces, die du selbst umsetzt, und Attrappen in Tests brauchen vielleicht neue Felder.
- Der Aufbau der Elemente in einem Diagramm. Klassennamen aus dieser Dokumentation bleiben.

## TypeScript

Die Typen brauchen TypeScript 5.7 oder neuer und `moduleResolution` mit `bundler`, `node16` oder
`nodenext`. Jede Version wird mit TypeScript 5.9, 6 und 7 getestet. Das Paket gibt es nur als ESM, und
seine einzige Abhängigkeit enthält Typen.

## Hilfe

Fragen, Fehler und Wünsche sind als
[Issue](https://github.com/MatthiasLettl/m-charts/issues) willkommen. Sicherheitsprobleme melde bitte
[vertraulich](https://github.com/MatthiasLettl/m-charts/blob/main/SECURITY.md).
