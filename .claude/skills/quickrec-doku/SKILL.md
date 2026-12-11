---
name: quickrec-doku
description: QuickRec-Handbücher, Entwicklerreferenz und die mit MkDocs veröffentlichte Dokumentation aktualisieren.
---

# Dokumentation pflegen

1. In `docs/CONTEXT.md` die Zielgruppe bestimmen. Bedienung im deutschen oder englischen Handbuch beschreiben, technische Verträge in `docs/DEVELOPER_GUIDE.md`. Aussagen über verfügbare Funktionen mit dem aktuellen Code abgleichen.

2. Bei neuen öffentlichen Seiten Navigation in `mkdocs.yml` und Einstieg in `docs/index.md` prüfen. Quellen unter `docs/` bearbeiten. Der Build erzeugt `site/`.

3. `python scripts/check_docs.py` ausführen. Mit den Abhängigkeiten aus `requirements-docs.txt` anschließend `python -m mkdocs build --strict` ausführen.

4. Im PR den Workflow Documentation prüfen. Nach einem beauftragten Merge oder Push auf main oder develop den Deployment-Job kontrollieren, wenn die Veröffentlichung Teil des Auftrags ist.
