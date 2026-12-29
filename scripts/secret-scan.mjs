// Scans the repository in the current directory for secrets with Secretlint.
//   node scripts/secret-scan.mjs            tracked and new files in the working tree
//   node scripts/secret-scan.mjs --history  every file version in all branches and tags
// Prints rule, path and commit only, never the value. Exit: 0 clean, 1 findings, 2 error.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX = 1024 * 1024 * 1024;
const here = dirname(fileURLToPath(import.meta.url));
const git = (args, options = {}) => execFileSync('git', args, { maxBuffer: MAX, ...options });
const gitText = (args) => git(args).toString('utf8');

function* workingTree(root) {
  const names = gitText(['-C', root, 'ls-files', '-z', '-co', '--exclude-standard']).split('\0').filter(Boolean);
  for (const path of new Set(names)) {
    const full = join(root, path);
    if (existsSync(full) && lstatSync(full).isFile()) yield { path, data: readFileSync(full) };
  }
}

function* history() {
  if (gitText(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    throw new Error('Shallow clone: fetch the full history first (git fetch --unshallow).');
  }
  const paths = new Map();
  for (const line of gitText(['rev-list', '--objects', '--all']).split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0 && space < line.length - 1) paths.set(line.slice(0, space), line.slice(space + 1));
  }
  const out = git(['cat-file', '--batch'], { input: [...paths.keys()].join('\n') + '\n' });
  for (let at = 0; at < out.length;) {
    const end = out.indexOf(10, at);
    const [sha, type, size] = out.toString('utf8', at, end).split(' ');
    if (type === 'missing' || !size) throw new Error(`Git object ${sha} is not readable.`);
    const data = out.subarray(end + 1, end + 1 + Number(size));
    at = end + 1 + Number(size) + 1;
    if (type === 'blob') yield { path: paths.get(sha), blob: sha, data };
  }
}

// Windows tools may write UTF-16, which would otherwise look binary.
function asText(data) {
  if (data[0] === 0xff && data[1] === 0xfe) return Buffer.from(data.toString('utf16le'));
  return data.subarray(0, 8000).includes(0) ? null : data;
}

// Additions to the Secretlint preset, which misses these cases.
const EXTRA = [
  ['private-key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----\s*(?:\\n)?[A-Za-z0-9+/=:]{20}/g],
  ['google-api-key', /\bAIza[\w-]{35}(?![\w-])/g],
  ['generic-secret', /(?:api|auth|access|private|client|secret|token|passw|pwd|credential)[\w.-]{0,30}["']?\s*(?:=|:|=>|:=)\s*["'`]([\w+/=.!@#$%^&*~-]{10,150})["'`]/gi],
];

function entropy(value) {
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
  return [...counts.values()].reduce((sum, n) => sum - (n / value.length) * Math.log2(n / value.length), 0);
}

function extraFindings(text) {
  const found = [];
  for (const [rule, pattern] of EXTRA) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1];
      // Names and words are not secrets: ask for a digit, a letter and high entropy.
      if (value !== undefined && !(/\d/.test(value) && /[a-z]/i.test(value) && entropy(value) >= 3.3)) continue;
      found.push({ rule, line: text.slice(0, match.index).split('\n').length });
    }
  }
  return found;
}

function introducedIn(blob) {
  const commits = gitText(['log', '--all', '--format=%h', `--find-object=${blob}`]).trim().split('\n');
  return commits.at(-1) || 'unknown';
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--history')) throw new Error('Usage: secret-scan.mjs [--history]');
  const full = args.includes('--history');
  const root = gitText(['rev-parse', '--show-toplevel']).trim();
  const temp = mkdtempSync(join(tmpdir(), 'qr-secret-scan-'));
  try {
    const files = new Map();
    const found = [];
    for (const entry of full ? history() : workingTree(root)) {
      const text = asText(entry.data);
      if (!text) continue;
      const name = `${files.size}__${basename(entry.path)}`;
      writeFileSync(join(temp, name), text);
      files.set(name, entry);
      for (const hit of extraFindings(text.toString('utf8'))) found.push({ entry, ...hit });
    }
    if (!files.size) throw new Error('No files to scan.');
    const cli = join(dirname(createRequire(import.meta.url).resolve('secretlint/package.json')), 'bin', 'secretlint.js');
    const run = spawnSync(process.execPath, [cli, '*', '--format=json', '--no-gitignore',
      '--secretlintrc', join(here, '..', '.secretlintrc.json')], { cwd: temp, encoding: 'utf8', maxBuffer: MAX });
    if (run.error) throw run.error;
    if (run.status !== 0 && run.status !== 1) throw new Error(`Secretlint failed (${run.status}): ${run.stderr.trim()}`);
    const results = JSON.parse(run.stdout);
    if (results.length !== files.size) throw new Error(`Secretlint checked ${results.length} of ${files.size} files.`);
    for (const result of results) {
      const entry = files.get(basename(result.filePath));
      for (const message of result.messages) found.push({ entry, rule: message.ruleId, line: message.loc.start.line });
    }
    for (const { entry, rule, line } of found) {
      console.error(`${entry.path}:${line}: ${rule}${entry.blob ? ` (commit ${introducedIn(entry.blob)})` : ''}`);
    }
    console.log(`${files.size} ${full ? 'file versions' : 'files'} scanned, ${found.length} findings`);
    return found.length || run.status ? 1 : 0;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`secret-scan: ${error.message}`);
  process.exitCode = 2;
}
