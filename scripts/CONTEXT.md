# scripts — check and build tools
## Inputs
Source parts under src/app and changed Git files.
## Process
build-bundles.mjs concatenates unchanged; affected-tests.mjs recommends checks; secret-scan.mjs looks for credentials in the working tree or, with --history, in every committed file version; check_docs.py checks links and the website navigation.
## Outputs
ui/app.js, src/INDEX.md, or check commands.
## Check
npm run build:check; npm run test:affected; npm run secret-scan; node --test tests/affected-tests.test.mjs tests/secret-scan.test.mjs; python scripts/check_docs.py.
