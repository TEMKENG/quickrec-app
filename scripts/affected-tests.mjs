import { execFileSync } from 'node:child_process';
let files = [];
try { files = execFileSync('git', ['diff', '--name-only', 'develop...HEAD'], {encoding:'utf8'}).split(/\r?\n/); } catch {}
for (const args of [['diff','--name-only'], ['diff','--cached','--name-only'], ['ls-files','--others','--exclude-standard']]) files.push(...execFileSync('git', args, {encoding:'utf8'}).split(/\r?\n/));
console.log('npm run build:check && npm run test:smoke');
if (files.some(f => f.startsWith('src-tauri/'))) console.log('cargo test --manifest-path src-tauri/Cargo.toml --quiet');
if (files.some(f => f.startsWith('docs/') || /^(agent|AGENTS|README)\.md$/.test(f))) console.log('python scripts/check_docs.py');
