import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'secret-scan.mjs');
// Assembled at runtime so that this file holds no token of its own.
// GitHub tokens end in a Base62 CRC32 of their 30 random characters; Secretlint ignores ones where it does not match.
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const random = 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0';
const checksum = Array.from({ length: 6 }, (_, i) => BASE62[Math.floor(crc32(random) / 62 ** (5 - i)) % 62]).join('');
const token = ['ghp', random + checksum].join('_');
let repo;

const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); };
const scan = (...args) => {
  const run = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' });
  return { status: run.status, output: run.stdout + run.stderr };
};

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'qr-secret-test-'));
  git('init', '-q');
  writeFileSync(join(repo, 'readme.txt'), 'nothing to see\n');
  commit('start');
});
after(() => rmSync(repo, { recursive: true, force: true }));

test('clean repository passes both modes', () => {
  assert.equal(scan().status, 0);
  assert.equal(scan('--history').status, 0);
});

test('new, uncommitted file with a token fails without printing the token', () => {
  writeFileSync(join(repo, '.env'), `TOKEN=${token}\n`);
  const result = scan();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /\.env:1: /);
  assert.ok(!result.output.includes(token));
});

test('UTF-16 file as written by Windows tools is scanned', () => {
  writeFileSync(join(repo, '.env'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`TOKEN=${token}\n`, 'utf16le')]));
  assert.equal(scan().status, 1);
});

test('deleted token is found in the history only', () => {
  commit('add token');
  rmSync(join(repo, '.env'));
  commit('remove token');
  assert.equal(scan().status, 0);
  const result = scan('--history');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /\.env:1: .*\(commit [0-9a-f]+\)/);
  assert.ok(!result.output.includes(token));
});

test('unknown option is an error, not a pass', () => {
  assert.equal(scan('--histroy').status, 2);
});

test('cases missing from the Secretlint preset are found, ordinary values are not', () => {
  const random = 'q7Zt2LmX9bVw4RkP8sDf3HjN6yGc1TaE5uIo';
  const cases = [
    `-----BEGIN RSA ${'PRIVATE'} KEY-----\n${random}`,
    `key = ${'AI' + 'za'}${random.slice(0, 35)}`,
    `my_service_api${'_key'} = "${random}"`,
    `pass${'word'} = "${random.slice(0, 14)}"`,
  ];
  cases.forEach((text, i) => writeFileSync(join(repo, `case${i}.txt`), text));
  const result = scan();
  assert.equal(result.status, 1, result.output);
  cases.forEach((_, i) => assert.match(result.output, new RegExp(`case${i}\\.txt:1: `)));
  assert.ok(!result.output.includes(random.slice(0, 14)));

  cases.forEach((_, i) => rmSync(join(repo, `case${i}.txt`)));
  writeFileSync(join(repo, 'plain.txt'), 'token = "your-token-here"\npassword: "changeme-please"\nauthor = "someone-else"\n');
  assert.equal(scan().status, 0);
});
