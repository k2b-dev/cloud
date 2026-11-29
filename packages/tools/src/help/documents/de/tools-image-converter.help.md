---
id: tools-image-converter
title: Bilder konvertieren
icon: ti ti-arrows-exchange
description: Wandle mehrere Bilder gemeinsam im Browser in JPEG, PNG, WebP oder Base64-HTML um.
order: 117
---

Der **Bildkonverter** verarbeitet JPEG, PNG, WebP, GIF, BMP, SVG, AVIF und HEIC/HEIF-Fotos vom iPhone in deinem Browser, ohne sie hochzuladen.

Der HEIC-Decoder wird nur geladen, wenn dein Browser das Foto nicht selbst lesen kann.

:::steps
1. Wähle **Bilder hinzufügen** oder ziehe Dateien irgendwo in den Arbeitsbereich.
2. Wähle bei Bedarf eine Vorschau vor dem Export aus, entferne sie oder drehe sie im Uhrzeigersinn.
:::

Die Exporteinstellungen öffnen sich automatisch, sobald du eine Datei hinzufügst. Sie bleiben geschlossen, solange jede Datei in der Liste fehlgeschlagen ist.

## Ausgabeformat wählen {icon="photo"}

:::reference
- **JPEG:** Ein breit kompatibles Fotoformat. Wähle die Qualität und die Hintergrundfarbe für transparente Pixel.
- **PNG:** Ein verlustfreies Format, das Transparenz erhält. Es hat keine Qualitätseinstellung.
- **WebP:** Ein kompaktes Webformat mit einstellbarer Qualität, das Transparenz unterstützt.
- **Base64-HTML:** **Als Base64-HTML kopieren** unter den Einstellungen kopiert vollständige `<img>`-Tags. Jedes Tag enthält seine Bilddaten direkt im `src`-Attribut.
:::

**Breite höchstens** und **Höhe höchstens** erhalten das Seitenverhältnis und vergrößern kleinere Bilder nie. Lass ein Feld leer, wenn Breite oder Höhe keine Grenze braucht. Die Grenzen gelten nach der Drehung. Die exportierten Maße bleiben also innerhalb der gewünschten Grenzen.

## Stapel exportieren {icon="package-export"}

Um nur einen Teil des Stapels zu exportieren, wähle zuerst einzelne Bilder aus. Ohne Auswahl exportiert die Hauptaktion jedes Bild, zum Beispiel **5 Bilder exportieren**. Mit Auswahl exportiert sie nur die ausgewählten Bilder. Jede Aktion zeigt ihre Anzahl an Bildern. Jede Zeile zeigt, was aus dem Bild wird, zum Beispiel **→ WebP · 1920 × 1440**.

Eine einzelne konvertierte Datei wird direkt heruntergeladen. Mehrere Dateien werden gemeinsam als `converted-images.zip` heruntergeladen. Um stattdessen ein Base64-HTML-Tag pro Bild zu kopieren, nutze **Als Base64-HTML kopieren**. Doppelte Dateinamen erhalten eine fortlaufende Nummer, damit kein Ergebnis ein anderes überschreibt.

:::info E-Mail-Signaturen
Base64-Bild-Tags sind in kontrolliertem HTML nützlich. E-Mail-Programme und empfangende Systeme unterstützen sie aber nicht einheitlich. Hochgeladene oder gehostete Signaturbilder sind meist zuverlässiger.
:::

## Verarbeitung im Browser verstehen {icon="shield-check"}

Der Konverter behält Quelldateien und Ergebnisse im aktuellen Browser-Tab. Er lädt sie nicht hoch und speichert sie nicht dauerhaft. Der Konverter rastert Vektorbilder und macht animierte Bilder zu Standbildern. Die konvertierte Ausgabe enthält keine Bildmetadaten.

## Fehler beim Hinzufügen beheben {icon="photo-x"}

Jede Datei bekommt eine Karte in der Bildliste. Während die Datei lädt, zeigt ihre Karte den aktuellen Schritt.
Eine Fehlerkarte zeigt weiterhin den Dateinamen, den Grund und einen Hinweis zur Lösung. Andere Bilder bleiben für den Export verfügbar.

:::reference
- **Format nicht unterstützt:** Wandle die Datei zuerst in JPEG, PNG, WebP oder HEIC um. Oder wähle eine andere Datei.
- **Foto zu groß:** Wenn der HEIC-Decoder benötigt wird, gilt eine Grenze von 50 MP und 64 MiB pro Foto. Verkleinere das Foto zuerst oder wähle eine andere Datei.
- **Bild nicht lesbar:** Die Datei ist möglicherweise beschädigt. Exportiere sie erneut aus der ursprünglichen App oder wähle eine andere Datei.
- **HEIC-Decoder nicht verfügbar:** Lade die Seite neu und versuche es noch einmal. Oder wandle das Foto zuerst in JPEG um.
:::

Entferne eine Fehlerkarte mit ihrem Papierkorb. **Alle entfernen** leert die ganze Liste, sobald alle Dateien fertig geladen sind.
