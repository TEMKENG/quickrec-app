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

### Parakeet über sherpa-onnx

**Parakeet TDT 0.6B V3** ist eine zweite Engine für gespeicherte Aufnahmen und Dateien. Unter **Einstellungen → KI-Modelle → Nach der Aufnahme** auswählen, **Modell installieren** und danach **Als Standard wählen**. Der einmalige Download umfasst rund 705 MB (sherpa-onnx und int8-Modell, SHA-256-geprüft). Parakeet läuft auf der CPU, erkennt die Sprache selbst (die Spracheinstellung wird ignoriert) und ist nicht für Live-Meetings verfügbar.

## Beliebige Dateien vom PC transkribieren

Die Schaltfläche **Datei transkribieren** steht unter **Aufnahme starten** und über der Mediathek. Damit lässt sich jede lokale Audio- oder Videodatei auswählen, etwa eine WhatsApp-Sprachnachricht (`.ogg`, `.opus`), `.m4a`, `.mp3`, `.wav` oder `.mp4`. Die Datei muss nicht mit QuickRec aufgenommen sein.

- Transkribiert wird mit dem Modell, das unter **Nach der Aufnahme** gewählt ist.
- Das Ergebnis erscheint als eigener Eintrag **Transkript** in der Mediathek (TXT und SRT im Speicherort). Die erste Zeile nennt die Quelldatei.
- Die Originaldatei bleibt unverändert, neben ihr wird nichts angelegt, und vorhandene Einträge werden nicht überschrieben.
- Formate, die Windows/WebView2 nicht dekodieren kann (zum Beispiel `.amr`), werden mit einer Fehlermeldung abgelehnt. Sehr große Dateien können am Arbeitsspeicher scheitern.

## Transkript bearbeiten

Öffne einen Eintrag mit Transkript und wähle **Bearbeiten**. **Speichern** (`Strg` + `S`) schreibt die TXT-Datei neu, **Verwerfen** kehrt zum gespeicherten Stand zurück. Ein nicht gespeicherter Entwurf bleibt erhalten, wenn du den Eintrag wechselst, und wird beim Beenden der App gesichert. Vor der ersten Änderung legt QuickRec die ursprüngliche Fassung als `<Name>.txt.orig` (und `<Name>.srt.orig`) im Aufnahmeordner ab. Untertitel werden mit angepasst, solange die Anzahl der Textzeilen gleich bleibt; sonst behalten sie den alten Wortlaut, und QuickRec meldet das. **Neu erstellen** fragt nach, bevor es eine Bearbeitung ersetzt.

## Video und Transkript gemeinsam ansehen

Gibt es zu einem Video Untertitel, ist beim Abspielen der gerade gesprochene Beitrag im Transkript markiert, auch während du bearbeitest. Ein Klick auf einen Beitrag springt an diese Stelle. Die Markierung gilt je Beitrag, nicht je Wort; bei Meetings kann ein Beitrag mehrere Sätze umfassen. Passt der bearbeitete Text nicht mehr zu den Untertiteln, zeigt QuickRec stattdessen **Gerade gesprochen** mit dem ursprünglichen Wortlaut.

## Transkripte lokal auswerten

Nach dem Öffnen eines fertigen Transkripts steht **Fragen zum Gespräch** bereit: oben vier Schnellaktionen (**Zusammenfassung**, **Wichtige Punkte**, **Aufgaben**, **Text bereinigen**), darunter der Verlauf und ein großes Eingabefeld für eigene Fragen (**Fragen** oder `Enter`; `Umschalt` + `Enter` macht eine neue Zeile). Im Meeting-Fenster steht der Bereich oben in der Seitenleiste und wird nach **Beenden** bedienbar. Antworten erscheinen während der Erzeugung; Deine Fragen stehen rechts, die Antworten links; jeder Eintrag behält seinen Verlauf, bis du die App beendest. Über **Kopieren** lassen sie sich in die Zwischenablage übernehmen. Die Bereinigung erzeugt eine separate Ausgabe und überschreibt das gespeicherte Original nicht.

Unter **Modell** (im Fragen-Bereich oder unter **Einstellungen → KI-Modelle**) wählst du **Qwen 2.5 0.5B · schnell** (rund 491 MB, Standard) oder **Qwen 2.5 1.5B · genauer** (rund 1,1 GB, braucht mehr Arbeitsspeicher und Zeit). Die Auswahl wird gespeichert. Beim ersten Einsatz eines Modells lädt QuickRec es zusammen mit eine lokale llama.cpp-CPU-Runtime herunter. Auf erkannten NVIDIA-Systemen wird zusätzlich eine CUDA-Runtime geladen (rund 376 MB) und automatisch verwendet; falls CUDA nicht startet, nutzt QuickRec die CPU-Runtime. Für den erstmaligen Download ist Internet erforderlich. Transkript und Fragen werden zur Verarbeitung nicht an einen Online-KI-Dienst gesendet; das Modell wird nach fünf Minuten Inaktivität beendet. In der aktuellen Windows-Version wird GPU-Beschleunigung für NVIDIA/CUDA angeboten; AMD/Vulkan und Apple/Metal werden nicht unterstützt.

Gespeicherte Meeting-Transkripte erscheinen ebenfalls in der Aufnahmen-Bibliothek und lassen sich dort wieder öffnen. Ihre TXT- und SRT-Dateien verwenden den lokalen Startzeitpunkt im Format `YYYYMMDD_HHMM_Aufnahme`; eine laufende Nummer verhindert Überschreiben bei Meetings in derselben Minute.

## Meeting-Modus

1. **Meeting** in der oberen Navigation öffnen, Titel und Mikrofon festlegen.
2. Whisper Small oder NVIDIA Nemotron auswählen und die gewünschte Audioquelle festlegen. Auch nicht installierte Modelle bleiben auswählbar; beim Auswählen wird direkt angezeigt, welche Runtime oder welches Modell noch fehlt.
3. **Meeting starten** anklicken. Bei fehlender Runtime oder fehlendem Whisper-Modell zeigt QuickRec den Grund direkt im Meeting-Fenster und bietet einen Einrichtungsschritt an.
4. Bei Systemaudio im Windows-Freigabedialog einen Bildschirm auswählen und **Systemaudio freigeben** aktivieren. Wenn eine Quelle nicht zugänglich ist, bleibt eine verständliche Fehlermeldung im Fenster stehen.
5. Mit **Pause/Fortsetzen** kontrollieren und mit **Beenden** die Aufnahme stoppen. Transkript als TXT/SRT speichern.

Nemotron verwendet NeMo-Speech.cpp über dessen lokale Realtime-Schnittstelle. Dabei bleiben Mikrofon und Systemaudio getrennt: Die eigene Stimme vom Mikrofon wird als **Ich** markiert; Systemaudio kann mit dem separat auswählbaren Modell **Nemotron 3 Diarization** in Sprecher aufgeteilt werden. Wähle das Diarisierungsmodell im Meeting-Fenster unter **Modelle und Sprechertrennung** aus und installiere es bei Bedarf direkt dort. Runtime, Nemotron-ASR und Diarisierungsmodell werden separat angezeigt und im lokalen Cache erkannt. Für Downloads ist Internet erforderlich. Für gemischtsprachige Meetings **Automatisch / mehrere Sprachen** einstellen. Parakeet TDT V3 ist ein Batch-Modell und wird deshalb nicht als Live-Meeting-Engine angeboten.

Während gesprochen wird, erscheint der laufende Text mit einer ungefähren lokalen Zeitmarke (`~`). Sobald die Runtime den Sprecherturn abschließt, werden genaue Wortzeiten verwendet und Mikrofon-/Systemaudio-Turns chronologisch ineinander sortiert. Sprecherwechsel erscheinen als getrennte Blöcke. Klicke auf ein Sprecherlabel, um es für das laufende Meeting umzubenennen. Die TXT-Datei enthält die lokale Uhrzeit, die SRT-Datei die verstrichene Meetingzeit. Wenn keine Wortzeiten vom Runtime-Ereignis geliefert werden, kennzeichnet `~` eine ungefähre Segmentzeit. Der Mikrofon-Livepfad wurde auf diesem Rechner mit synthetischer Sprache getestet; die Systemaudio-Diarisierung benötigt noch einen Ende-zu-Ende-Test mit installiertem Diarisierungsmodell. Andere Runtime-/Hardwarekombinationen sind ebenfalls noch nicht validiert.

### Meeting zusätzlich als Video aufnehmen

Vor dem Start wählst du unter **Aufzeichnung** zwischen **Nur Transkript (kein Video)** (Standard), **Bildschirm**, **Kamera** und **Bildschirm + Kamera**. Bei **Bildschirm + Kamera** liegt das Kamerabild unten rechts im selben Video. Während der Aufnahme zeigen eine Vorschau und die Kopfzeile (**Video läuft: …**), was aufgezeichnet wird. Das Video enthält den Ton der gewählten Audioquelle. Nach **Beenden** speichert QuickRec Video, TXT und SRT unter demselben Namen; in der Mediathek erscheinen sie als ein Eintrag. Pausen fehlen im Video und sind in den Untertiteln herausgerechnet. Beim Bildschirmvideo ist auch das QuickRec-Fenster sichtbar, wenn du den ganzen Bildschirm freigibst. Schließt du die App während der Aufnahme, wird das Video gespeichert; die letzten gesprochenen Sekunden können im Transkript fehlen. Informiere alle Beteiligten auch über die Videoaufnahme.

## Navigation und Mediathek

Über **Aufnehmen** gelangst du zum Studio, über **Mediathek** zur gesamten Sammlung. Im Studio stehen die letzten Aufnahmen unter dem Sucher; **Alle anzeigen** öffnet die Mediathek. Nach einer Aufnahme ersetzen Video, Transkript und Auswertung den Sucher, **Neue Aufnahme** oder der Reiter **Aufnehmen** führen zurück.

- Suche nach Titeln, filtere Videos, reine Transkripte (Meetings und importierte Dateien) oder Einträge mit Transkript und sortiere nach Datum oder Titel.
- Große Sammlungen werden in Gruppen von 24 Einträgen angezeigt. **Weitere Aufnahmen anzeigen** lädt die nächsten Einträge; Videovorschauen werden erst in der Nähe des sichtbaren Bereichs geladen.
- **Öffnen** zeigt das Video oder Meeting-Originaltranskript; die Mediathek wechselt dabei in eine Liste mit Detailansicht daneben. Den Titel im Ergebnisfeld ändern und mit Enter bestätigen.
- Das Ordnersymbol zeigt die Datei im Explorer. Das Papierkorbsymbol öffnet zuerst eine Bestätigung; die Dateien werden nicht endgültig gelöscht.
- KI-Antworten sind ausdrücklich als abgeleitete Ergebnisse gekennzeichnet. Das Originaltranskript bleibt unabhängig davon erhalten.

![Die neue Mediathek](screenshots/mediathek.png)

## Darstellung und barrierearme Bedienung

Das Sonnen- bzw. Mondsymbol oben rechts wechselt zwischen **hellem und dunklem Modus**; dieselbe Wahl steht unter **Einstellungen → Darstellung & Kürzel → Farbschema**. Standard ist dunkel. Kamera-Blase und Steuerleiste bleiben immer dunkel, weil sie über dem Bildschirminhalt liegen.

Unter **Einstellungen → Darstellung & Kürzel** kannst du außerdem Animationen reduzieren und den Kontrast erhöhen. Die Windows-Vorgabe für reduzierte Bewegung wird immer beachtet. Beide Optionen werden lokal gespeichert und zwischen allen Fenstern synchronisiert.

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
| Transkript meldet keine lesbare Tonspur | Aufnahme mit Mikrofon oder Systemton erstellen. Bei importierten Dateien ein gängiges Format verwenden (z. B. M4A, MP3, OGG, WAV, MP4). |
| Whisper-Einrichtung schlägt fehl | Internet prüfen und erneut starten. Bei falscher Prüfsumme wird der Download verworfen. |

## Datenschutz

Vor einem Meeting müssen Anwender die nötige Zustimmung aller Beteiligten einholen. Die Aufzeichnung muss erkennbar sein. In dieser Arbeitsversion ist die Meeting-Funktion noch nicht vollständig abgesichert oder freigegeben; siehe [Implementierungsbericht](IMPLEMENTATION_REPORT.md).

![Experimentelle Meeting-Oberfläche der laufenden App](screenshots/meeting-modus.png)
