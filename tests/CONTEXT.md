# tests — tool tests
## Inputs
Scripts under scripts and their expected check commands.
## Process
Check public behavior with small, isolated cases.
## Outputs
Automated Node tests without access to user data.
## Check
node --test tests/affected-tests.test.mjs tests/secret-scan.test.mjs.
