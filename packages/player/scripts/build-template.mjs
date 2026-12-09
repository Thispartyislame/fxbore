#!/usr/bin/env node
/*
 * Builds the client player's page template (ADR-027) into src/template.generated.ts.
 *
 *   pnpm --filter @fxstudio/player build
 *
 * 1. Vite bundles src/page/worklet.ts (host processor + FXCore emulator) into one ES module, as a string.
 * 2. Vite bundles src/page/main.ts into one classic script; `virtual:player-worklet` is that string.
 * 3. The script and src/page/style.css are inlined into src/page/template.html, with a Content Security
 *    Policy that allows only that exact script (by its SHA-256) and the worklet's data: URL.
 *
 * The result is committed, so the desktop app (Vite dev and Tauri release builds) and Node tests import it
 * with no build step. It also records a hash of every source file that went in; test/template.test.ts fails
 * when any of them changes without a rebuild. Output is deterministic for the same sources and Vite version.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = join(root, '..', '..');
const page = join(root, 'src', 'page');

/** Source text with LF line endings, so hashes don't depend on how git checked the files out. */
const readLf = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const rel = (p) => relative(repo, p).split(sep).join('/');

async function bundle(entry, format, plugins = []) {
  const result = await build({
    configFile: false,
    root,
    logLevel: 'warn',
    plugins,
    esbuild: { legalComments: 'none' },
    build: {
      write: false,
      emptyOutDir: false,
      minify: 'esbuild',
      target: 'es2022',
      sourcemap: false,
      reportCompressedSize: false,
      assetsInlineLimit: 0,
      lib: { entry, formats: [format], name: 'FxStudioPlayer', fileName: () => 'out.js' },
      rollupOptions: {
        output: { inlineDynamicImports: true },
        // The workspace packages have no import-time side effects (their READMEs say so), so code that is
        // not used, such as the ISA table on the main thread, is left out.
        treeshake: {
          moduleSideEffects: (id) => !/[\\/]packages[\\/](fxcore-core|audio|contracts)[\\/]/.test(id),
        },
      },
    },
  });
  const out = (Array.isArray(result) ? result[0] : result).output;
  const assets = out.filter((o) => o.type === 'asset');
  if (assets.length) throw new Error(`Unexpected extra files: ${assets.map((a) => a.fileName).join(', ')}`);
  const chunk = out.find((o) => o.type === 'chunk');
  // Only modules with code in the bundle (barrels and tree-shaken files don't change the output).
  const modules = Object.entries(chunk.modules)
    .filter(([id, m]) => !id.startsWith('\0') && m.renderedLength > 0)
    .map(([id]) => id);
  if (process.env.PLAYER_BUILD_VERBOSE)
    for (const [id, m] of Object.entries(chunk.modules)) console.log(format, m.renderedLength, rel(id));
  return { code: chunk.code.trim(), modules };
}

/** dom.ts falls back to `new URL('./worklet-processor.ts', import.meta.url)`; the player always passes a URL. */
const noDefaultWorkletUrl = {
  name: 'player-no-default-worklet-url',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith(`${sep}audio${sep}src${sep}dom.ts`) && !id.endsWith('/audio/src/dom.ts')) return null;
    const from = "new URL('./worklet-processor.ts', import.meta.url).href";
    if (!code.includes(from)) throw new Error('packages/audio/src/dom.ts changed: update build-template.mjs');
    return { code: code.replace(from, "''"), map: null };
  },
};

const worklet = await bundle(join(page, 'worklet.ts'), 'es');
const virtualWorklet = {
  name: 'player-worklet-code',
  resolveId: (id) => (id === 'virtual:player-worklet' ? '\0player-worklet' : null),
  load: (id) => (id === '\0player-worklet' ? `export default ${JSON.stringify(worklet.code)};` : null),
};
const main = await bundle(join(page, 'main.ts'), 'iife', [virtualWorklet, noDefaultWorkletUrl]);

const css = readLf(join(page, 'style.css'))
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
  .replace(/\s*([{};:,>])\s*/g, '$1')
  .replace(/;}/g, '}')
  .trim();

for (const [what, text] of [
  ['script', main.code],
  ['style', css],
]) {
  // Inline text must not be able to close its element or open an HTML comment (the HTML parser would act on it).
  if (/<\/(script|style)|<!--|<script/i.test(text))
    throw new Error(`The inlined ${what} contains "</script", "</style", "<script" or "<!--"`);
  if (/https?:\/\//i.test(text)) throw new Error(`The inlined ${what} contains a web address`);
}

const scriptHash = createHash('sha256').update(main.code, 'utf8').digest('base64');
const csp = [
  "default-src 'none'",
  `script-src 'sha256-${scriptHash}' data:`,
  "style-src 'unsafe-inline'",
  "img-src 'none'",
  "media-src 'none'",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

let html = readLf(join(page, 'template.html'));
const fill = (pattern, value, what) => {
  if (!pattern.test(html)) throw new Error(`template.html has no ${what}`);
  html = html.replace(pattern, () => value);
};
fill(/<style>\s*%%STYLE%%\s*<\/style>/, `<style>${css}</style>`, '%%STYLE%%');
fill(/<script>\s*%%SCRIPT%%\s*<\/script>/, `<script>${main.code}</script>`, '%%SCRIPT%%');
fill(/%%CSP%%/, csp, '%%CSP%%');
for (const p of ['%%TITLE%%', '%%PAYLOAD%%'])
  if (html.split(p).length !== 2) throw new Error(`template.html must hold ${p} exactly once`);

const inputs = [
  ...new Set([
    ...worklet.modules,
    ...main.modules,
    join(page, 'worklet.ts'),
    join(page, 'template.html'),
    join(page, 'style.css'),
    fileURLToPath(import.meta.url),
  ]),
]
  .map((p) => rel(p))
  .sort();
const inputHashes = Object.fromEntries(inputs.map((p) => [p, sha256Hex(readLf(join(repo, p)))]));

const out = `// GENERATED by packages/player/scripts/build-template.mjs. Do not edit: run \`pnpm --filter @fxstudio/player build\`.
// The client player page, with %%TITLE%% and %%PAYLOAD%% left for renderPlayerHtml (ADR-027).

/** The page template: self-contained HTML (inline script, style and AudioWorklet code). */
export const PLAYER_TEMPLATE: string = ${JSON.stringify(html)};

/** SHA-256 (hex, LF line endings) of every source file bundled into the template, by repo-relative path. */
export const PLAYER_TEMPLATE_INPUTS: Readonly<Record<string, string>> = ${JSON.stringify(inputHashes, null, 2)};
`;
writeFileSync(join(root, 'src', 'template.generated.ts'), out);
console.log(
  `player template: ${html.length} bytes (script ${main.code.length}, worklet ${worklet.code.length}, style ${css.length}), ${inputs.length} inputs`,
);
