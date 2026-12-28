// Writes one text file with the licences of everything a release contains besides this project:
// the npm packages it runs or bundles, the font, the drum kit, the bass, a network written after
// another program, and the engine's C++ libraries.
// usage: node scripts/third-party-notices.mjs --engine <engine dir> --out <file>
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: { engine: { type: 'string' }, out: { type: 'string' } },
});
if (!values.out) throw new Error('--out is needed');

const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
// Built into the window's page, so they ship although npm calls them development packages.
const BUNDLED = ['node_modules/react', 'node_modules/react-dom', 'node_modules/scheduler'];

const RULE = '='.repeat(88);
const parts = [
  'KrasiBeats is licensed under the GNU AGPL, version 3 or later (see LICENSE).',
  'It contains the work below, each under its own licence.',
];
const missing = [];
const add = (title, text) => parts.push(`${RULE}\n${title}\n${RULE}\n\n${text.trim()}`);
const licenceFile = (dir) =>
  readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|-|$)/i.test(f) && !/\.js$/.test(f));

for (const [path, info] of Object.entries(lock.packages)) {
  if (!path || (info.dev && !BUNDLED.includes(path)) || info.optional) continue;
  const dir = join(ROOT, path);
  const name = `${path.replace(/^.*node_modules\//, '')} ${info.version} (${info.license ?? 'see below'})`;
  const file = existsSync(dir) ? licenceFile(dir) : undefined;
  if (file) add(name, readFileSync(join(dir, file), 'utf8'));
  else {
    missing.push(name);
    add(name, `Licence: ${info.license ?? 'unknown'}. The package carries no licence file.`);
  }
}
const electron = lock.packages['node_modules/electron']?.version;
add(
  `Electron ${electron} (MIT)`,
  `${readFileSync(join(ROOT, 'node_modules/electron/LICENSE'), 'utf8')}\n
The licences of Chromium and the other parts of Electron: electron/LICENSES.chromium.html`,
);
add(
  'Inter typeface (SIL Open Font License 1.1)',
  readFileSync(join(ROOT, 'screen/src/fonts/OFL.txt'), 'utf8'),
);
add(
  'Drum kit samples (GNU GPL, version 2 or later)',
  readFileSync(join(ROOT, 'engine/assets/kit/COPYRIGHT'), 'utf8'),
);
add('Bass samples (CC0 1.0)', readFileSync(join(ROOT, 'share/bass/COPYRIGHT'), 'utf8'));
add(
  'Beat This!, after which core/src/audio/dsp/beat-net.ts was written (MIT)',
  readFileSync(join(ROOT, 'core/src/audio/dsp/beat-net.LICENSE'), 'utf8'),
);
const engineNotices = values.engine ? join(values.engine, 'ENGINE-NOTICES.txt') : '';
if (engineNotices && existsSync(engineNotices))
  parts.push(readFileSync(engineNotices, 'utf8').trim());
else if (values.engine)
  throw new Error(`${engineNotices} is missing (scripts/build-engine.sh writes it)`);

writeFileSync(values.out, `${parts.join('\n\n')}\n`);
console.log(
  `${values.out}: ${parts.length - 2} entries${missing.length ? `, without a licence file: ${missing.join(', ')}` : ''}`,
);
