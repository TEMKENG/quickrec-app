import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Rust tests are selected by module; changes to shared configuration run all tests.
export function commandsFor(files) {
  const commands = ['npm run build:check', 'npm run test:smoke'];
  const rust = new Set();
  let allRust = false;
  for (const file of files) {
    if (file === 'src-tauri/src/main.rs') { rust.add('tests::meeting_stem_requires_the_requested_timestamp_format'); rust.add('tests::recordings_and_meeting_transcripts_do_not_claim_the_same_stem'); }
    else if (file === 'src-tauri/src/transcribe.rs' || file.startsWith('src-tauri/src/transcribe/')) rust.add('transcribe::tests::');
    else if (file === 'src-tauri/src/transcript_ai.rs') rust.add('transcript_ai::tests::');
    else if (file.startsWith('src-tauri/')) allRust = true;
  }
  const cargo = 'cargo test --manifest-path src-tauri/Cargo.toml --quiet';
  if (allRust) commands.push(cargo);
  else for (const filter of rust) commands.push(`${cargo} ${filter}`);
  if (files.some(f => f.startsWith('docs/') || f.startsWith('skills/') || ['zensical.toml', 'scripts/check_docs.py'].includes(f) || /^(agent|AGENTS|README|CHANGELOG)\.md$/.test(f))) commands.push('python scripts/check_docs.py');
  if (files.some(f => f === 'scripts/affected-tests.mjs' || f === 'tests/affected-tests.test.mjs')) commands.push('node --test tests/affected-tests.test.mjs');
  if (files.some(f => ['scripts/secret-scan.mjs', 'tests/secret-scan.test.mjs', '.secretlintrc.json'].includes(f))) commands.push('node --test tests/secret-scan.test.mjs');
  return commands;
}
function gitFiles(args) {
  return execFileSync('git', args, {encoding:'utf8'}).split(/\r?\n/).filter(Boolean);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const base = execFileSync('git', ['merge-base', 'HEAD', 'develop'], {encoding:'utf8'}).trim();
    const files = [...gitFiles(['diff','--name-only',base,'HEAD']), ...gitFiles(['diff','--name-only']), ...gitFiles(['diff','--cached','--name-only']), ...gitFiles(['ls-files','--others','--exclude-standard'])];
    console.log(commandsFor(files).join(' && '));
  } catch (error) { console.error('Testauswahl fehlgeschlagen:', error.message); process.exitCode = 1; }
}
