---
id: gateway-ops-reference
title: Referenz
icon: ti ti-book
description: Zustände, Regeln für die Webhook-Zustellung und Grenzen der Diagnosen nachschlagen.
order: 120
---

Gateway Ops fasst Signale der Plattform zusammen. Es zeigt keine rohen Redis-Schlüssel. Für Protokolle, Telemetrie, Einstellungen, Metriken und Health-Webhooks nutzt es die vorhandenen Dienst-APIs.

## Zustände lesen {icon="point"}

Für interne Webhook-Ziele muss der Betreiber `GATEWAY_OPS_WEBHOOK_ALLOWED_TARGETS` in Gateway Ops setzen; standardmäßig sind nur öffentliche Ziele erlaubt, Weiterleitungen werden nie verfolgt.

:::reference
- **OK:** Die berücksichtigten Apps sind online, und ihr Zustand ist für die Zustandsprüfung des Gateways aktuell genug.
- **Warnung:** Eine App ist erreichbar, meldet aber veraltete Zustandsinformationen oder einen anderen beeinträchtigten Zustand.
- **Fehler:** Mindestens eine berücksichtigte App ist offline oder so beeinträchtigt, dass die Zustandsprüfung für den gewählten Umfang fehlschlägt.
:::

## Webhook-Zustellung verstehen {icon="send"}

:::reference
- **Senden bei:** Ein Webhook kann bei **OK**, **Warnung**, **Fehler**, **Wiederherstellung** oder **Jede Prüfung** senden, also bei jeder geplanten Prüfung. Wählst du keinen Auslöser, nutzt er Fehler und Wiederherstellung.
- **Wiederholungsintervall:** Eine nicht behobene Warnung oder ein nicht behobener Fehler wird erst nach dem eingestellten Intervall erneut gesendet. Das Intervall muss mindestens eine Minute und höchstens dreißig Tage betragen.
- **Zeitüberschreitung:** Die Zeitüberschreitung für die Zustellung muss mindestens eine und höchstens dreißig Sekunden betragen. Eine fehlgeschlagene Zustellung aktualisiert den letzten Fehler und den Fehlerzähler des Webhooks.
- **Nutzlast:** Eine GET-Zustellung sendet eine Ping-Anfrage. Eine POST-Zustellung sendet JSON mit dem Modus und dem Zustandsbericht des Gateways für den gewählten Umfang.
- **Signatur:** Jede Zustellung trägt die Standard-Webhooks-Header `webhook-id`, `webhook-timestamp` und `webhook-signature`, signiert mit dem Geheimnis des Alarms. Cloud zeigt das Geheimnis einmal an, beim Anlegen des Alarms; **Geheimnis erneuern** zeigt ein neues, und das bisherige signiert noch 24 Stunden mit. Wie ein Empfänger sie prüft, zeigt die Betriebsdokumentation auf der Seite **Alert webhooks**.
:::

:::info Grenzen der Diagnosen kennen
Redis-Präfixe stammen aus einer begrenzten Stichprobe, nicht aus einer vollständigen Ansicht aller Rohschlüssel. Zeilenzahlen in Postgres sind Schätzungen des Planners, keine exakten Werte aus vollständigen Tabellenscans.
:::

## PostgreSQL-Verbindungen lesen {icon="point"}

PostgreSQL-Verbindungen und ihr Limit beziehen sich auf den Datenbankserver. PgBouncer-Clients, Pool-Limits und Wartezeiten im Pool sind nicht enthalten; überwache PgBouncer separat. Bei Transaction-Pooling stehen die Sitzungen für gemeinsam genutzte PostgreSQL-Backends. Eine fehlgeschlagene Sitzungs- oder Indexabfrage erscheint als Ladefehler, nicht als leere Liste.
