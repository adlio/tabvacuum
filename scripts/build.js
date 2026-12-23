#!/usr/bin/env node
// Copies src/ into dist/<browser>/ and writes that browser's manifest with the
// version from package.json.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const { version } = readJson(path.join(ROOT, 'package.json'));

for (const browser of ['firefox', 'chrome']) {
  const dist = path.join(ROOT, 'dist', browser);
  fs.rmSync(dist, { recursive: true, force: true });
  fs.cpSync(SRC, dist, {
    recursive: true,
    filter: file => !/^manifest\..*\.json$/.test(path.basename(file)),
  });
  const manifest = { ...readJson(path.join(SRC, `manifest.${browser}.json`)), version };
  fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Built ${dist}`);
}
