# scripts — check and build tools
## Inputs
Source parts under src/app and changed Git files.
## Process
build-bundles.mjs concatenates unchanged; affected-tests.mjs recommends checks.
## Outputs
ui/app.js, src/INDEX.md, or check commands.
## Check
npm run build:check; npm run test:affected; node --test tests/affected-tests.test.mjs; python scripts/check_docs.py.
