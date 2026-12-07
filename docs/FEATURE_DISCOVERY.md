# Futuristik-Feature-Discovery

> Historischer Auswahlbeleg (L4). Aktiver Einstieg für Agenten: [../agent.md](../agent.md) und [CONTEXT.md](CONTEXT.md).

Die Innovationsrunde wurde als fünf getrennte Analyse-Durchläufe durchgeführt; sie verwendet keine Behauptung über parallele Subagenten.

## Runde 1: Kandidaten

| Agentenbereich | Kandidaten |
|---|---|
| AI/Dokumentation | Lokale Meeting-Zusammenfassung, automatische Kapitelmarker, semantische Aufnahme-Suche |
| Meeting Intelligence | Lokale Aktionspunkte, Entscheidungshistorie, Nachfassen-Erinnerungen |
| Audio/Medien | Stimmprofil-basierte Kapitel, lokale Stille/Topic-Erkennung, Sprecherwechsel-Marker |
| Workflow | Aktionspunkte in lokale Dateien exportieren, Vorlage für Folge-Mails, Folder-Watch-Automatisierung |
| UX/Datenschutz | Lokales Volltext-Highlighting, Hardware-basierte Datenschutz-Anzeige, lokale Voice-Notes |

## Bewertung

Die lokale Aktionspunkt-Erkennung erzielte den besten Gesamtwert: hoher praktischer Mehrwert, geringe Komplexität, vollständige Offline-Ausführung, gute QuickRec-Integration und geringe Privacy-Risiken.

## Finale Auswahl

**Lokaler Meeting-Aktions-Extraktor** wurde gewählt.

Die Variante erkennt im laufenden Transkript Hinweise wie „Bitte“, „TODO“, „Nächster Schritt“, „prüfen“ und „senden“. Sie speichert keine Daten extern und enthält keine Cloud-Abhängigkeit.
