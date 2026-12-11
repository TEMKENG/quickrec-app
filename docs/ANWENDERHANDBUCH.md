# QuickRec – Anwenderhandbuch

Dieses Handbuch richtet sich an Anwender der Windows-App. Es beschreibt die Aufnahmefunktionen und den experimentellen Meeting-Modus; siehe [Implementierungsbericht](IMPLEMENTATION_REPORT.md) für den aktuellen Verifikationsstatus.

![QuickRec-Hauptfenster im laufenden Betrieb](screenshots/hauptfenster.png)

![Aufnahme mit schwebender Kamera-Blase und Steuerleiste](screenshots/waehrend-der-aufnahme.png)

![Die QuickRec-Steuerleiste während einer laufenden Aufnahme](screenshots/steuerleiste.png)

## Voraussetzungen und Installation

- Windows 10 ab Version 2004 oder Windows 11
- WebView2 (unter Windows 11 normalerweise bereits vorhanden)
- QuickRec-Setup herunterladen und für den eigenen Windows-Benutzer installieren

Für die Installation sind normalerweise keine Administratorrechte erforderlich. Bei einer Windows-Schutzmeldung kann der Installer unsigniert sein.

## Erste Aufnahme

Die Ansicht **Aufnehmen** funktioniert wie eine Kamera: Oben zeigt der **Sucher** die gewählte Szene samt Kameraform, darunter liest sich das Deck von links nach rechts – **Szene**, **Quellen**, **Aufnahme starten**. **Feinschliff** öffnet Kameraform, Countdown und Format. Das Einstellungssymbol oben rechts öffnet ein eigenes Fenster mit den Kategorien Aufnahme & Geräte, Speicherort, Transkription, KI-Modelle sowie Darstellung & Kürzel.

1. Im Hauptfenster einen Modus auswählen: **Bildschirm + Kamera**, **Nur Bildschirm** oder **Nur Kamera**.
2. Mikrofon, Kamera und gewünschte Audioquellen festlegen.
3. **Aufnahme starten** wählen.
4. Im Windows-Freigabedialog den gesamten Bildschirm oder ein Fenster auswählen. Für Systemton muss die Freigabe von Systemaudio im Dialog aktiviert sein.
5. Während der Aufnahme zeigt der Sucher `REC` und die Laufzeit. **Stoppen & speichern** und **Pause** stehen direkt im Hauptfenster bereit. Zusätzlich gibt es die schwebende Steuerleiste:
   - **Pause/Weiter** pausiert oder setzt fort.
   - **Stopp** beendet und speichert.
   - **Verwerfen** verwirft die Aufnahme.

Bei Bildschirm + Kamera ist die Kamera-Blase Teil der Bildschirmaufnahme, wenn der gesamte Bildschirm geteilt wird. Bei der Freigabe eines einzelnen Fensters ist sie nicht im Video enthalten.

## Kamera-Blase

- Die Blase lässt sich mit der Maus verschieben.
- Form und Größe können im Hauptfenster oder über die Blasensteuerung geändert werden.
- Unterstützte Formen: Kreis, abgerundetes Quadrat, 4:3 und 16:9.
- Das Ausblenden der Blase schaltet die Kameravorschau aus.

## Transkription

QuickRec unterstützt lokale Transkription mit **Whisper Small**, **Whisper Large V3** und **Whisper Large V3 Turbo**:

1. Im Bereich **Einstellungen → KI-Modelle → Nach der Aufnahme** das gewünschte Modell installieren. Whisper Small lädt Runtime und Modell; Large V3 und Large V3 Turbo laden eine platzsparende Q5_0-Variante (etwa 1,1 GB bzw. 575 MB). Downloads werden per SHA-256 geprüft.
2. Die Sprache auf Deutsch, Englisch oder automatische Erkennung setzen.
3. Automatische Transkription nach einer Aufnahme aktivieren oder bei einer bestehenden Aufnahme **Transkript erstellen** wählen.
4. TXT-Text kopieren oder öffnen. Eine SRT-Datei enthält Untertitelzeitmarken.

Die Einrichtung benötigt einmalig Internet. Danach läuft die Whisper-Transkription lokal. Deutsch, Englisch, Französisch, Spanisch und Italienisch können einzeln gewählt werden. Für Gespräche mit mehreren Sprachen **Automatisch / mehrere Sprachen** wählen: QuickRec übergibt keinen festen Sprachhinweis und transkribiert den gesprochenen Wortlaut, statt ihn zu übersetzen. Für Meetings ist zusätzlich NVIDIA Nemotron 3.5 ASR Streaming verfügbar.

Unter **Einstellungen → KI-Modelle** schalten die zwei Ansichten **Nach der Aufnahme** und **Live-Meeting** die Modellauswahl passend zum jeweiligen Anwendungsfall um. Ein Dropdown zeigt zunächst nur das gewählte Modell; nach Auswahl erscheinen Status, Beschreibung, Hardware, Lizenz und die passende Installationsaktion. Noch nicht installierte Modelle bleiben auswählbar.

## Transkripte lokal auswerten

Nach dem Öffnen eines fertigen Video- oder Meeting-Transkripts steht **Auswerten & Fragen** bereit. Das kompakte Panel bietet Zusammenfassung, wichtige Punkte, Aufgaben und nächste Schritte, sprachliche Bereinigung sowie eigene Fragen. Antworten erscheinen während der Erzeugung; über **Antwort kopieren** lassen sie sich in die Zwischenablage übernehmen. Die Bereinigung erzeugt eine separate Ausgabe und überschreibt das gespeicherte Original nicht.

Beim ersten Einsatz lädt QuickRec das Qwen2.5-0.5B-Instruct-Modell (rund 491 MB) und eine lokale llama.cpp-CPU-Runtime herunter. Auf erkannten NVIDIA-Systemen wird zusätzlich eine CUDA-Runtime geladen (rund 376 MB) und automatisch verwendet; falls CUDA nicht startet, nutzt QuickRec die CPU-Runtime. Für den erstmaligen Download ist Internet erforderlich. Transkript und Fragen werden zur Verarbeitung nicht an einen Online-KI-Dienst gesendet; das Modell wird nach fünf Minuten Inaktivität beendet. In der aktuellen Windows-Version wird GPU-Beschleunigung für NVIDIA/CUDA angeboten; AMD/Vulkan und Apple/Metal werden nicht unterstützt.

Gespeicherte Meeting-Transkripte erscheinen ebenfalls in der Aufnahmen-Bibliothek und lassen sich dort wieder öffnen. Ihre TXT- und SRT-Dateien verwenden den lokalen Startzeitpunkt im Format `YYYYMMDD_HHMM_Aufnahme`; eine laufende Nummer verhindert Überschreiben bei Meetings in derselben Minute.

## Meeting-Modus

1. **Meeting** in der oberen Navigation öffnen, Titel und Mikrofon festlegen.
2. Whisper Small oder NVIDIA Nemotron auswählen und die gewünschte Audioquelle festlegen. Auch nicht installierte Modelle bleiben auswählbar; beim Auswählen wird direkt angezeigt, welche Runtime oder welches Modell noch fehlt.
3. **Meeting starten** anklicken. Bei fehlender Runtime oder fehlendem Whisper-Modell zeigt QuickRec den Grund direkt im Meeting-Fenster und bietet einen Einrichtungsschritt an.
4. Bei Systemaudio im Windows-Freigabedialog einen Bildschirm auswählen und **Systemaudio freigeben** aktivieren. Wenn eine Quelle nicht zugänglich ist, bleibt eine verständliche Fehlermeldung im Fenster stehen.
5. Mit **Pause/Fortsetzen** kontrollieren und mit **Beenden** die Aufnahme stoppen. Transkript als TXT/SRT speichern.

Nemotron verwendet NeMo-Speech.cpp über dessen lokale Realtime-Schnittstelle. Dabei bleiben Mikrofon und Systemaudio getrennt: Die eigene Stimme vom Mikrofon wird als **Ich** markiert; Systemaudio kann mit dem separat auswählbaren Modell **Nemotron 3 Diarization** in Sprecher aufgeteilt werden. Wähle das Diarisierungsmodell im Meeting-Fenster unter **Modelle und Sprechertrennung** aus und installiere es bei Bedarf direkt dort. Runtime, Nemotron-ASR und Diarisierungsmodell werden separat angezeigt und im lokalen Cache erkannt. Für Downloads ist Internet erforderlich. Für gemischtsprachige Meetings **Automatisch / mehrere Sprachen** einstellen. Parakeet TDT V3 ist ein Batch-Modell und wird deshalb nicht als Live-Meeting-Engine angeboten.

Während gesprochen wird, erscheint der laufende Text mit einer ungefähren lokalen Zeitmarke (`~`). Sobald die Runtime den Sprecherturn abschließt, werden genaue Wortzeiten verwendet und Mikrofon-/Systemaudio-Turns chronologisch ineinander sortiert. Sprecherwechsel erscheinen als getrennte Blöcke. Klicke auf ein Sprecherlabel, um es für das laufende Meeting umzubenennen. Die TXT-Datei enthält die lokale Uhrzeit, die SRT-Datei die verstrichene Meetingzeit. Wenn keine Wortzeiten vom Runtime-Ereignis geliefert werden, kennzeichnet `~` eine ungefähre Segmentzeit. Der Mikrofon-Livepfad wurde auf diesem Rechner mit synthetischer Sprache getestet; die Systemaudio-Diarisierung benötigt noch einen Ende-zu-Ende-Test mit installiertem Diarisierungsmodell. Andere Runtime-/Hardwarekombinationen sind ebenfalls noch nicht validiert.

## Navigation und Mediathek

Über **Aufnehmen** gelangst du zum Studio, über **Mediathek** zur gesamten Sammlung. Im Studio stehen die letzten Aufnahmen unter dem Sucher; **Alle anzeigen** öffnet die Mediathek. Nach einer Aufnahme ersetzen Video, Transkript und Auswertung den Sucher, **Neue Aufnahme** oder der Reiter **Aufnehmen** führen zurück.

- Suche nach Titeln, filtere Videos, Meetings oder Einträge mit Transkript und sortiere nach Datum oder Titel.
- Große Sammlungen werden in Gruppen von 24 Einträgen angezeigt. **Weitere Aufnahmen anzeigen** lädt die nächsten Einträge; Videovorschauen werden erst in der Nähe des sichtbaren Bereichs geladen.
- **Öffnen** zeigt das Video oder Meeting-Originaltranskript; die Mediathek wechselt dabei in eine Liste mit Detailansicht daneben. Den Titel im Ergebnisfeld ändern und mit Enter bestätigen.
- Das Ordnersymbol zeigt die Datei im Explorer. Das Papierkorbsymbol öffnet zuerst eine Bestätigung; die Dateien werden nicht endgültig gelöscht.
- KI-Antworten sind ausdrücklich als abgeleitete Ergebnisse gekennzeichnet. Das Originaltranskript bleibt unabhängig davon erhalten.

![Die neue Mediathek](screenshots/mediathek.png)

## Darstellung und barrierearme Bedienung

Unter **Einstellungen → Darstellung & Kürzel** kannst du Animationen reduzieren und den Kontrast erhöhen. Die Windows-Vorgabe für reduzierte Bewegung wird immer beachtet. Beide Optionen werden lokal gespeichert und zwischen allen Fenstern synchronisiert.

Tab und Umschalt+Tab bewegen den Fokus. Das Meeting-Studio hält den Tastaturfokus im geöffneten Arbeitsbereich; Escape schließt es nach dem Beenden. Sprecherumbenennung und Papierkorb-Bestätigung sind echte Tastaturdialoge. Die Steuerung der Kamera-Blase ist auch ohne Hover sichtbar und bei Mauszeiger oder Tastaturfokus vollständig hervorgehoben.

Die Aufnahmeleiste zeigt Aufnahme/Pause als Text, die Dauer sowie Mikrofon-/Systemaudioindikatoren der tatsächlich erfassten Streams. Der Meetingzähler zeigt die Sitzungsdauer einschließlich Pausen und bleibt beim Beenden stehen. **Zwischenstand speichern** sichert während des laufenden Meetings die bisher finalisierten Beiträge, ohne die Sitzung zu unterbrechen. Für die vollständige Endfassung zuerst beenden und anschließend TXT/SRT speichern.

## Speicherort und Aufnahmen

Der Standardordner ist `Videos\QuickRec`. Neue Dateien erhalten standardmäßig das lokale Aufnahmedatum und die Startzeit im Format `JJJJMMTT_SSMM_Aufnahme`, zum Beispiel `20260512_1435_Aufnahme.mp4`. Sekunden werden ausgelassen; wenn zwei Aufnahmen in derselben Minute starten, ergänzt QuickRec eine laufende Nummer. Über **Ändern…** kann ein anderer Ordner gewählt werden. Bereits vorhandene Aufnahmen werden dabei nicht verschoben. Umbenennen und Löschen über die Bibliothek betrifft auch zugehörige TXT- und SRT-Dateien; Löschen verschiebt sie in den Papierkorb.

Die Speicherorteinstellung befindet sich in `%APPDATA%\app.quickrec.desktop\settings.json`.

## Tastenkürzel

| Kürzel | Aktion |
|---|---|
| `Alt` + `Shift` + `R` | Aufnahme starten oder stoppen |
| `Alt` + `Shift` + `P` | Pause oder fortsetzen |

## Häufige Probleme

| Problem | Lösung |
|---|---|
| Schaltfläche „Teilen“ ist deaktiviert | Im Windows-Dialog zuerst auf das Vorschaubild klicken. |
| Kamera-Blase fehlt im Video | Den gesamten Bildschirm statt eines einzelnen Fensters freigeben. |
| Kamera oder Mikrofon ist belegt | Andere Apps wie Teams oder Zoom schließen und QuickRec erneut versuchen. |
| Kein Systemton im Video | Systemaudio im Freigabedialog und in QuickRec aktivieren. |
| Transkript meldet keine lesbare Tonspur | Aufnahme mit Mikrofon oder Systemton erstellen. |
| Whisper-Einrichtung schlägt fehl | Internet prüfen und erneut starten. Bei falscher Prüfsumme wird der Download verworfen. |

## Datenschutz

Vor einem Meeting müssen Anwender die nötige Zustimmung aller Beteiligten einholen. Die Aufzeichnung muss erkennbar sein. In dieser Arbeitsversion ist die Meeting-Funktion noch nicht vollständig abgesichert oder freigegeben; siehe [Implementierungsbericht](IMPLEMENTATION_REPORT.md).

![Experimentelle Meeting-Oberfläche der laufenden App](screenshots/meeting-modus.png)
