#!/usr/bin/env node
/*
 * Cross-engine determinism check for the built-in clips (src/clips.ts).
 *
 * Renders every clip at 44.1 and 48 kHz under Node (V8, the engine in Chromium and Windows WebView2) and under
 * a second engine given on the command line, and fails if any hash differs. On macOS CI the second engine is
 * JavaScriptCore's `jsc` shell, the engine inside WKWebView (what Tauri uses on macOS). Locally, `bun`
 * (also JavaScriptCore) works.
 *
 *   node packages/audio/scripts/clips-engine-check.mjs <engine-binary> [args...]
 *
 * The clip source is type-stripped with Node's built-in `module.stripTypeScriptTypes` (Node >= 22.13), so the
 * second engine runs exactly the same code with no bundler in between.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = readFileSync(join(here, '..', 'src', 'clips.ts'), 'utf8');
const js = stripTypeScriptTypes(ts, { mode: 'transform' }).replace(/^export /gm, '');
const driver = `
;(function () {
  var out = {};
  for (var c of CLIPS) {
    out[c.id] = {};
    for (var sr of [44100, 48000]) out[c.id][sr] = clipHash(renderClip(c.id, sr)[0]);
  }
  var line = 'CLIPHASHES ' + JSON.stringify(out);
  if (typeof print === 'function') print(line); else console.log(line);
})();
`;
const file = join(mkdtempSync(join(tmpdir(), 'clips-')), 'clips-check.js');
writeFileSync(file, js + driver);

function run(cmd, args) {
  const r = spawnSync(cmd, [...args, file], { encoding: 'utf8' });
  if (r.error) throw r.error;
  const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith('CLIPHASHES '));
  if (r.status !== 0 || !line) {
    console.error(`${cmd} failed (status ${r.status}):\n${r.stdout}\n${r.stderr}`);
    process.exit(2);
  }
  return JSON.parse(line.slice('CLIPHASHES '.length));
}

const [engine, ...engineArgs] = process.argv.slice(2);
if (!engine) {
  console.error('usage: clips-engine-check.mjs <engine-binary> [args...]');
  process.exit(2);
}
const v8 = run(process.execPath, []);
const other = run(engine, engineArgs);
let bad = 0;
for (const id of Object.keys(v8)) {
  for (const sr of Object.keys(v8[id])) {
    const ok = v8[id][sr] === other[id]?.[sr];
    if (!ok) bad++;
    console.log(
      `${ok ? 'same' : 'DIFF'}  ${id} @ ${sr} Hz  node=${v8[id][sr]}  ${engine}=${other[id]?.[sr]}`,
    );
  }
}
if (bad) {
  console.error(`${bad} clip renders differ between engines`);
  process.exit(1);
}
console.log('all clip renders are bit-identical across engines');
