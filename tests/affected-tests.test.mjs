import test from 'node:test';
import assert from 'node:assert/strict';
import { commandsFor } from '../scripts/affected-tests.mjs';

test('selects only the Rust module affected by a source change', () => {
  const commands = commandsFor(['src-tauri/src/transcribe/nemo.rs']);
  assert.ok(commands.some(c => c.endsWith('transcribe::tests::')));
  assert.ok(!commands.some(c => c.endsWith('transcript_ai::tests::')));
});
test('configuration changes run the complete Rust suite once', () => {
  const commands = commandsFor(['src-tauri/src/main.rs', 'src-tauri/Cargo.toml']);
  assert.deepEqual(commands.filter(c => c.startsWith('cargo test')), ['cargo test --manifest-path src-tauri/Cargo.toml --quiet']);
});
test('documentation and selection changes include their checks', () => {
  const commands = commandsFor(['docs/index.md', 'scripts/affected-tests.mjs']);
  assert.ok(commands.includes('python scripts/check_docs.py'));
  assert.ok(commands.includes('node --test tests/affected-tests.test.mjs'));
  assert.ok(commandsFor(['zensical.toml']).includes('python scripts/check_docs.py'));
  assert.ok(commandsFor(['scripts/secret-scan.mjs']).includes('node --test tests/secret-scan.test.mjs'));
});
