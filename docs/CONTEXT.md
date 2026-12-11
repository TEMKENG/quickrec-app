# docs - ICM-Dokumentationskatalog für QuickRec

One job: Agenten direkt in die aktive Entwicklerreferenz (`DEVELOPER_GUIDE.md`) leiten und umfangreiche historische Berichte, Screenshots sowie Endanwender-Handbücher aus dem Standard-Kontext fernhalten.

## Inputs
- Reference (bei Bedarf): `../AGENTS.md`
- Reference (bei Bedarf): `../agent.md`

Do NOT load: [USER_GUIDE.md](USER_GUIDE.md), [ANWENDERHANDBUCH.md](ANWENDERHANDBUCH.md), [UI_UX_REDESIGN_REPORT.md](UI_UX_REDESIGN_REPORT.md), [UI_UX_AUDIT.md](UI_UX_AUDIT.md), [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md), [FEATURE_DISCOVERY.md](FEATURE_DISCOVERY.md), [performance/ASR_MODEL_BENCHMARK.md](performance/ASR_MODEL_BENCHMARK.md), `screenshots/` oder `testing/`, sofern die Aufgabe nicht ausdrücklich Anwendertexte oder historische Prüfbelege betrifft.

## Process
1. Aufgabe über [../agent.md](../agent.md) zuordnen; für Technik, IPC, gepinnte Modell-Hashes, UI-Tokens, Versionierung und Testläufe ausschließlich [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) heranziehen.
2. Bei nutzersichtbaren Funktionsänderungen die entsprechende Stelle in `USER_GUIDE.md` (kompakt Englisch), `ANWENDERHANDBUCH.md` (ausführlich Deutsch) und `../CHANGELOG.md` (`Unreleased`) nachziehen.
3. Keine vergänglichen Arbeitsbranch-Namen, erfundenen Prüfsummen/Benchmarks oder Sitzungsprotokolle eintragen.

## Outputs
- Gezielte Pflege von `DEVELOPER_GUIDE.md` und `../agent.md` (sowie bei Funktionsänderungen Handbücher & `../CHANGELOG.md`).

GitHub Pages wird aus `mkdocs.yml` gebaut und nach Pushes auf main und develop veröffentlicht.

## Check
`python -m mkdocs build --strict` prüft den Website-Build.
`python scripts/check_docs.py` prüft alle relativen Markdown-Links, `#Anker`, `@Pointer`, `## Inputs`-Pfade und das Verbot vergänglicher Arbeitsbranch-Referenzen.
