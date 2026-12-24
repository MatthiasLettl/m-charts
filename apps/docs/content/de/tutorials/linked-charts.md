---
title: Ein verknüpftes Dashboard
description: Stell ein Streudiagramm, ein Histogramm und eine Tabelle nebeneinander und lass eine Auswahl in einem die anderen filtern.
source: 567d84ad819a
---

In dieser Anleitung baust du ein kleines Dashboard für 200.000 Taxifahrten. Wählst du im Histogramm
die Nachtstunden aus, zeigen Streudiagramm und Tabelle nur noch die Fahrten der Nacht. Das dauert
etwa 15 Minuten. [Dein erstes Diagramm](/tutorials/first-chart/) solltest du vorher gebaut haben.

::example{name="linked" height="620"}

Probier es aus: Zieh mit der rechten Taste über einige Balken des Histogramms. Auf dem Handy hältst
du einen Finger kurz auf dem Diagramm und ziehst dann. `Esc` oder der Knopf beendet die Auswahl.

Der Code oben ist vollständig. Das sind seine Schritte:

## 1. Drei Elemente

Jedes Diagramm braucht ein Element mit einer Höhe. Das Raster stellt zwei davon nebeneinander, und auf dem
Handy untereinander.

## 2. Dieselben Zeilen in jedem Diagramm

Zeile 5 muss überall dieselbe Fahrt sein. Leg die Arrays einmal an und gib jedem Diagramm die, die es
zeigt. Die Arrays werden gemeinsam genutzt und brauchen keinen zusätzlichen Speicher.

Jedes Diagramm hat seine eigene Form für die Spalten: Streudiagramme haben `x` und `y`, Histogramme
`valuesByParameter`. `createTableColumns` macht aus den Spalten eines Streudiagramms die einer
Tabelle.

## 3. Eine Datenansicht für jedes Diagramm

Eine Verknüpfung filtert über eine [Datenansicht](/guides/filter-and-style/). Leg pro Diagramm eine
an und gib sie als `clientView` mit:

::code{name="view"}

## 4. Verknüpfen

::code{name="link"}

Das ist alles. Ein Diagramm zeigt die Zeilen, die zur Auswahl der anderen passen. Sich selbst filtert
es nicht, damit du weiterhin siehst, was neben deiner Auswahl liegt.

## 5. Die Anzahl zeigen

::code{name="count"}

## 6. Einen eigenen Filter ergänzen

Nicht jeder Filter kommt aus einem Diagramm. Dieser könnte zu einem Kästchen gehören:

::code{name="own"}

## Wie es weitergeht

- [Verknüpfte Diagramme](/guides/linked-plots/) erklärt, wie sich eine Auswahl noch kombinieren lässt.
- [Ansichten speichern und teilen](/guides/save-views/) legt den Stand des Dashboards in die Adresse.
- Der [Explorer](https://m-charts.matthiaslettl.com/explorer) ist ein größeres Dashboard aus denselben
  Funktionen. Du kannst dort deine eigene Datei öffnen.
