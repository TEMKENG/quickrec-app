import fs from 'node:fs';
import path from 'node:path';
const dir = 'src/app';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort();
const chunks = files.map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
const header = '// GENERIERT aus src/app/*.js – nicht bearbeiten; npm run build ausführen.\n';
const bundle = header + chunks.join('');
const index = '# Quellindex (generiert)\n\n' + files.map((f, i) => {
  const symbols = [...chunks[i].matchAll(/^(?:async )?function (\w+)|^const (\w+)/gm)].map(m => m[1] || m[2]);
  return `- [${f}](app/${f}): ${chunks[i].split('\n').length - 1} Zeilen; ${symbols.join(', ') || 'Fortsetzung'}`;
}).join('\n') + '\n';
let bad = false;
for (const [file, value] of [['ui/app.js', bundle], ['src/INDEX.md', index]]) {
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== value) { console.error(`${file} veraltet: npm run build`); bad = true; }
  } else fs.writeFileSync(file, value);
}
if (bad) process.exitCode = 1;
