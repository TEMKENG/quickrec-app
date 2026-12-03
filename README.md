# QuickRec

**Bildschirm und Kamera aufnehmen, mit automatischem Transkript, komplett lokal auf deinem Windows-PC.**

QuickRec ist eine kleine Windows-App (Installer 1,5 MB) im Stil von Loom: Du nimmst deinen Bildschirm auf, dein Gesicht schwebt in einer verschiebbaren Kamera-Blase darüber, und am Ende bekommst du ein MP4-Video plus Transkript. Es gibt kein Konto und keine Cloud. Videos und Texte verlassen deinen Rechner nie.

![Während der Aufnahme: Kamera-Blase und Steuerleiste über dem Hauptfenster](docs/screenshots/waehrend-der-aufnahme.png)

> Die Screenshots zeigen das Testbild der virtuellen Kamera (grüner Kreis) statt eines echten Gesichts. Sie werden mit `tools/screenshots.ps1` direkt aus der echten App erzeugt, siehe [Screenshots aktualisieren](#screenshots-aktualisieren).

---

## Inhalt

- [Funktionen](#funktionen)
- [Installation](#installation)
- [Erste Aufnahme in 4 Schritten](#erste-aufnahme-in-4-schritten)
- [Kamera-Blase: Form, Größe, Position](#kamera-blase-form-größe-position)
- [Transkript](#transkript)
- [Speicherort ändern](#speicherort-ändern)
- [Tastenkürzel](#tastenkürzel)
- [Häufige Probleme](#häufige-probleme)
- [Datenschutz](#datenschutz)
- [Für Entwickler](#für-entwickler)

---

## Funktionen

| | |
|---|---|
| 🖥️ **3 Modi** | Bildschirm + Kamera · nur Bildschirm · nur Kamera |
| 🙂 **Kamera-Blase** | Schwebt über allen Fenstern, frei verschiebbar, 4 Formen, Größe einstellbar. Sie wird mit aufgenommen. |
| 🎙️ **Ton** | Mikrofon und Systemton werden gemischt aufgenommen. |
| ⏯️ **Steuerleiste** | Timer, Pause, Stopp, Verwerfen. Sie erscheint **nicht** im Video. |
| 📝 **Transkript** | Läuft lokal mit [whisper.cpp](https://github.com/ggml-org/whisper.cpp) und speichert `.txt` sowie Untertitel (`.srt`). |
| 📂 **Speicherort** | Frei wählbar, Standard ist `Videos\QuickRec`. |
| 🔒 **Keine Abfragen** | Kamera und Mikrofon werden in der App einmalig erlaubt, ohne Nachfragen bei jeder Aufnahme. |
| 💾 **Sicher** | Die Aufnahme wird laufend auf die Festplatte geschrieben. Wird die App während einer Aufnahme geschlossen, wird die Aufnahme vorher gespeichert. |

## Installation

1. Lade `QuickRec_<version>_x64-setup.exe` aus den [Releases](../../releases) herunter.
2. Führe die Datei aus. Es sind keine Administratorrechte nötig, installiert wird nur für deinen Benutzer.
   Windows zeigt eventuell **„Der Computer wurde durch Windows geschützt“**, weil der Installer nicht signiert ist. Klicke dann auf **Weitere Informationen → Trotzdem ausführen**.
3. Starte **QuickRec** über die Verknüpfung auf dem Desktop oder im Startmenü.

**Voraussetzungen:** Windows 10 (ab 2004) oder Windows 11. WebView2 ist in Windows 11 bereits enthalten, unter Windows 10 installiert es der Installer bei Bedarf automatisch.

**Deinstallieren:** *Einstellungen → Apps → QuickRec → Deinstallieren.* Deine Videos bleiben erhalten.

## Erste Aufnahme in 4 Schritten

![Hauptfenster](docs/screenshots/hauptfenster.png)

1. **Modus wählen** (oben links): *Bildschirm + Kamera*, *Nur Bildschirm* oder *Nur Kamera*. Wählst du einen Modus mit Kamera, erscheint sofort die Kamera-Blase. So siehst du dich schon vor der Aufnahme.
2. **„● Aufnahme starten“** klicken.
3. **Bildschirm auswählen:** Windows öffnet einen Dialog *„Wählen Sie aus, was geteilt werden soll“*.
   - Klicke zuerst **auf das Vorschaubild** (z. B. *Gesamter Bildschirm*). Es bekommt einen blauen Rahmen.
   - Erst danach wird der Knopf **„Teilen“** bzw. **„Mit Audio teilen“** aktiv. Vorher ist er grau.
   - Für den Systemton (z. B. ein Video, das du zeigst) muss **„Systemaudio freigeben“** eingeschaltet sein.
   - Teilst du nur ein einzelnes **Fenster**, ist die Kamera-Blase nicht im Video. Wähle dafür *Gesamter Bildschirm*.
4. Nach dem Countdown läuft die Aufnahme. Das Hauptfenster wird minimiert und unten erscheint die Steuerleiste:

   ![Steuerleiste](docs/screenshots/steuerleiste.png)

   | Knopf | Wirkung |
   |---|---|
   | ⏸ / ▶ | Pause / Weiter |
   | ■ Stopp | Aufnahme beenden und speichern |
   | 🗑 | Aufnahme verwerfen, es wird nichts gespeichert |

   Die Steuerleiste kannst du am Timer greifen und verschieben. Sie ist im fertigen Video **nicht** zu sehen.

Nach dem Stopp öffnet sich das Hauptfenster wieder mit dem Video. Dort kannst du:
- **den Titel ändern:** ins Titelfeld klicken, tippen und Enter drücken. Die Datei wird umbenannt.
- **„📂 Im Ordner zeigen“** wählen, um die MP4-Datei im Explorer zu öffnen, etwa zum Verschicken oder Hochladen.
- in **„Meine Aufnahmen“** alle Videos des Speicherorts sehen. 🗑 verschiebt eine Aufnahme in den Papierkorb, nicht endgültig.

## Kamera-Blase: Form, Größe, Position

![Die vier Formen der Kamera-Blase](docs/screenshots/kamera-formen.png)

- **Verschieben:** Klicke in die Blase und ziehe sie, wohin du willst.
- **Form:** im Hauptfenster unter *Kamera-Form*, oder direkt an der Blase: Maus darüber, dann **◐**.
  Zur Auswahl stehen Kreis, abgerundetes Quadrat, Rechteck 4:3 und Breitbild 16:9.
- **Größe:** Maus über die Blase, dann **−** / **+**.
- **Ausblenden:** Maus über die Blase, dann **✕**. Wieder einblenden: einen Modus mit Kamera neu anklicken.
- **Kamera wechseln:** im Hauptfenster unter *Kamera*.

Die Blase ist ein normales Fenster auf deinem Bildschirm. Deshalb landet sie bei *Gesamter Bildschirm* automatisch im Video, genau an der Stelle, an der du sie siehst.

## Transkript

QuickRec erkennt die Sprache in deinen Aufnahmen **offline** mit whisper.cpp und dem Modell *small*.

**Einmalig einrichten:** Links unter *Speichern & Transkript* auf **„⬇ Transkription einrichten“** klicken. QuickRec lädt dann:
- das whisper.cpp-Programm (~9 MB, [offizielles GitHub-Release](https://github.com/ggml-org/whisper.cpp/releases)),
- das Sprachmodell `ggml-small.bin` (~488 MB, [Hugging Face](https://huggingface.co/ggerganov/whisper.cpp)).

Beide Dateien werden per **SHA-256-Prüfsumme** kontrolliert und unter `%LOCALAPPDATA%\app.quickrec.desktop\whisper` gespeichert. Danach ist kein Internet mehr nötig.

**Verwenden:**
- Mit **„Nach Aufnahme automatisch transkribieren“** entsteht das Transkript direkt nach jedem Stopp.
- Für ältere Aufnahmen: Video öffnen, dann **„Transkript erstellen“**.
- **Transkript-Sprache:** Deutsch, Englisch oder *Automatisch erkennen*.
- **📋 Kopieren** legt den Text in die Zwischenablage, **📄 Als Datei öffnen** öffnet ihn im Editor.
- Aufnahmen mit Transkript tragen in der Liste das Merkmal **📝 Text**.

Neben jedem Video entstehen zwei Dateien mit gleichem Namen:

```
Produkt-Demo.mp4   ← Video
Produkt-Demo.txt   ← Transkript als Text
Produkt-Demo.srt   ← Untertitel, z. B. für YouTube oder VLC
```

Beim Umbenennen oder Löschen in QuickRec werden `.txt` und `.srt` mitgenommen.
**Dauer:** Gemessen: 13 Sekunden Sprache brauchten 6 Sekunden. Rechne mit etwa der halben Videolänge, je nach PC.

## KI-Modelle und Meeting-Modus

Unter **KI-Modelle & Transkription** zeigt QuickRec die verfügbaren ASR-Modelle mit Anbieter, Lizenz, Hardwarehinweisen und Installationsstatus. Whisper Small bleibt vollständig verfügbar und wird für bestehende Installationen als Standard beibehalten.

- Jede neue Aufnahme kann ein anderes installiertes Modell verwenden.
- Normale Aufnahmen und Meetings besitzen getrennte Standardauswahlen.
- Whisper Large V3 und Large V3 Turbo werden erst auswählbar, wenn für die vorhandene whisper.cpp-Runtime ein verifizierter GGML-Download und SHA-256-Prüfsumme bestätigt sind.
- Parakeet TDT 0.6B V3 ist für Batch-Transkription vorgesehen. Es wird nicht fälschlich als natives Streaming-Modell angezeigt.
- Nemotron 3.5 ASR Streaming 0.6B unterstützt natives Streaming über NeMo-Speech.cpp. Die Schaltfläche kann die offiziell dokumentierte Windows-Runtime installieren.

Der **Meeting-Modus** kann Mikrofon, Systemaudio oder beides erfassen und zeigt erkannte Abschnitte fortlaufend. Die Whisper-Variante arbeitet abschnittsweise mit höherer Latenz und wird als solche gekennzeichnet; sie ist kein natives Streaming. Das finale Transkript kann als TXT und SRT gespeichert werden. Die Aktionspunkt-Erkennung arbeitet lokal und erkennt Hinweise wie „Bitte“, „Nächster Schritt“, „TODO“ oder „prüfen“.

## Speicherort ändern

Links unter *Speichern & Transkript → Speicherort*:
- **„Ändern…“** öffnet die Ordnerauswahl. Neue Aufnahmen landen ab sofort dort, und die Liste *Meine Aufnahmen* zeigt diesen Ordner.
- **„Standard“** setzt den Speicherort zurück auf `Videos\QuickRec`. Dieser Knopf erscheint nur, wenn ein anderer Ordner gewählt ist.

Vorhandene Videos werden **nicht** verschoben. Die Einstellung liegt in `%APPDATA%\app.quickrec.desktop\settings.json`.

## Tastenkürzel

Die Kürzel funktionieren überall, auch wenn QuickRec im Hintergrund ist:

| Kürzel | Aktion |
|---|---|
| `Alt` + `Shift` + `R` | Aufnahme starten / stoppen |
| `Alt` + `Shift` + `P` | Pause / Weiter |

## Häufige Probleme

| Problem | Lösung |
|---|---|
| „Teilen“ bzw. „Mit Audio teilen“ ist grau | Im Dialog erst auf das **Vorschaubild** klicken. |
| Kamera-Blase fehlt im Video | Im Dialog *Gesamter Bildschirm* wählen, nicht ein einzelnes Fenster. |
| „Kamera/Mikrofon wird von einer anderen App benutzt“ | Teams, Zoom & Co. schließen und erneut starten. |
| Kamera bleibt schwarz | Windows-Einstellungen → *Datenschutz & Sicherheit → Kamera*: „Desktop-Apps den Zugriff erlauben“ einschalten. Gleiches gilt unter *Mikrofon*. |
| Kein Systemton im Video | Im Teilen-Dialog „Systemaudio freigeben“ einschalten und in QuickRec „Systemton mitschneiden“ aktivieren. |
| Transkript: „Die Aufnahme hat keine lesbare Tonspur“ | Die Aufnahme hatte weder Mikrofon noch Systemton. |
| Einrichtung des Transkripts schlägt fehl | Internetverbindung prüfen und erneut klicken. Bei einer falschen Prüfsumme wird der Download verworfen und nichts installiert. |

## Datenschutz

- Videos, Transkripte und Einstellungen bleiben **auf deinem PC**.
- QuickRec geht nur ins Internet, wenn du **„Transkription einrichten“** klickst, um einmalig whisper.cpp und das Modell herunterzuladen.
- Die Kamera ist nur an, solange die Blase sichtbar ist. Mit ✕ an der Blase oder dem Modus *Nur Bildschirm* wird sie ausgeschaltet.

---

## Für Entwickler

### Aufbau

```
quickrec-app/
├─ ui/                     Oberfläche (HTML/JS, ohne Build-Schritt)
│  ├─ index.html           Hauptfenster: Einstellungen, Aufnahme, Bibliothek, Transkript
│  ├─ bubble.html          Kamera-Blase (randloses, transparentes Fenster)
│  └─ toolbar.html         Steuerleiste während der Aufnahme
├─ src-tauri/              Tauri v2 (Rust)
│  ├─ src/main.rs          Dateien schreiben, Fenster, Speicherort, Kürzel, WebView2-Berechtigungen
│  ├─ src/transcribe.rs    whisper.cpp herunterladen (SHA-256), WAV schreiben, Transkript erzeugen
│  ├─ tauri.conf.json      Fenster, Installer (NSIS), Asset-Protokoll
│  └─ capabilities/        Erlaubte Tauri-APIs
├─ selftest.ps1            End-to-End-Test der echten App
├─ tools/screenshots.ps1   Erzeugt die Screenshots in docs/screenshots
└─ docs/screenshots/       Bilder für diese README
```

So funktioniert es:
- **Aufnahme:** `getDisplayMedia` (Bildschirm) und `getUserMedia` (Kamera, Mikrofon) laufen in WebView2. Der Ton wird mit der Web Audio API gemischt, `MediaRecorder` erzeugt MP4. Die Daten gehen sekündlich als Binärdaten an Rust und werden direkt angehängt (`.part`, nach dem Stopp umbenannt).
- **Keine Kamera-Abfragen:** `main.rs` registriert einen `PermissionRequested`-Handler auf dem WebView2-Core, der Kamera und Mikrofon erlaubt.
- **Steuerleiste nicht im Video:** `set_content_protected(true)`, unter Windows `WDA_EXCLUDEFROMCAPTURE`.
- **Transkript:** Das Fenster dekodiert die Tonspur mit `OfflineAudioContext` auf 16 kHz mono und schickt sie als PCM an Rust. Rust schreibt eine WAV-Datei und startet `whisper-cli.exe` ohne Konsolenfenster. Den Fortschritt liest es aus der Ausgabe und sendet ihn an die Oberfläche.
  Hinweis: Rust-Demuxer wie symphonia lehnen die MP4 von Chromiums MediaRecorder ab (`missing sl config descriptor`). Deshalb dekodiert WebView2 den Ton.
- **Alle Tauri-Befehle sind `async`.** Synchrone Befehle laufen auf dem UI-Thread und können sich dort mit WebView2 blockieren, was zu „Keine Rückmeldung“ führt.

### Voraussetzungen

- Windows 10/11 mit [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)
- [Rust](https://rustup.rs/) (Toolchain `stable-x86_64-pc-windows-msvc`)
- Visual Studio Build Tools mit „Desktopentwicklung mit C++“
- [Node.js](https://nodejs.org/), nur für die Tauri-CLI

### Starten und bauen

```powershell
npm install
npx tauri dev      # App im Entwicklungsmodus starten
npx tauri build    # Installer bauen → src-tauri\target\release\bundle\nsis\QuickRec_<version>_x64-setup.exe
```

> Tipp: Liegt der Projektordner sehr tief (Pfad länger als ~150 Zeichen), scheitert der MSVC-Linker am Windows-Pfadlimit (`LNK1104`). Dann einen kurzen Build-Ordner setzen: `$env:CARGO_TARGET_DIR = "C:\qr-target"`.

### Tests

`selftest.ps1` startet die **echte** App mit virtueller Kamera bzw. virtuellem Mikrofon, steuert sie und prüft das Ergebnis:

```powershell
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode screencam    # Aufnahme, Pause, Blase verschieben, 4 Formen
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode recclose     # App schließen WÄHREND einer Aufnahme → wird gespeichert
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode transcribe   # Windows spricht einen Satz → Aufnahme → Transkript
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode dir          # Speicherort wechseln, aufnehmen, zurücksetzen
```

Mit `-Exe "$env:LOCALAPPDATA\QuickRec\quickrec.exe"` testest du die installierte Version. Die Tests nutzen einen Temp-Ordner, deine echten Aufnahmen bleiben unberührt. Beim ersten `transcribe` werden whisper.cpp und das Modell geladen (~500 MB).

### Screenshots aktualisieren

```powershell
powershell -ExecutionPolicy Bypass -File tools\screenshots.ps1
```

Das Skript startet die App im Doku-Modus. Es nutzt die Testbild-Kamera und als Mikrofon die Windows-Sprachausgabe, erzeugt Demo-Aufnahmen in einem Temp-Ordner und fotografiert nur das App-Fenster.
Vor jedem Bild prüft es an 25 Punkten, dass **kein fremdes Fenster** im Bildbereich liegt. Andernfalls bricht es ab, ohne etwas zu speichern. Prüfe die Bilder in `docs/screenshots/` trotzdem vor dem Commit.

### Release veröffentlichen

1. Version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` und `package.json` erhöhen.
2. `npx tauri build`
3. Auf GitHub ein Release anlegen und `QuickRec_<version>_x64-setup.exe` als Asset hochladen. Installer gehören nicht ins Repository, siehe `.gitignore`.

---

## Lizenz

QuickRec steht unter der [MIT-Lizenz](LICENSE).

Bausteine von Dritten:
- [Tauri](https://tauri.app/): MIT/Apache-2.0
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp) und die Whisper-Modelle: MIT. Sie werden nicht mitgeliefert, sondern erst beim Einrichten der Transkription heruntergeladen.
