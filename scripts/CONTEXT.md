# scripts — Prüf- und Buildwerkzeuge
## Inputs
Quellteile unter src/app und geänderte Git-Dateien.
## Process
build-bundles.mjs verkettet unverändert; affected-tests.mjs empfiehlt Prüfungen.
## Outputs
ui/app.js, src/INDEX.md beziehungsweise Prüfbefehle.
## Check
npm run build:check; npm run test:affected; python scripts/check_docs.py.
