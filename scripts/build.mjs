import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shell, callback, workers } from './browser-options.mjs';

// A release uses a fresh destination and the exact output list. Old chunks
// and any installed local apps in public/builds never enter the executable.
export async function buildBrowser(root = 'public') {
  const files = [];
  const outdir = join(root, 'ui');
  await mkdir(join(root, 'fonts'), {recursive:true});
  const copy = async (src, dest) => {
    const path = join(root, dest);
    await copyFile(src, path);
    files.push(path);
  };
  for (const font of ['inter', 'nunito', 'jetbrains-mono']) {
    await copy('node_modules/@fontsource-variable/' + font + '/files/' + font + '-latin-wght-normal.woff2',
      'fonts/' + font + '.woff2');
  }
  for (const options of [shell, callback, workers]) {
    const result = await build({...options, outdir, metafile:true});
    files.push(...Object.keys(result.metafile.outputs));
  }

  // Preserve the upstream UMD boundary. Only an iOS worker loads this GPL-2.0
  // ARM64 provider. It contains the CPU's Wasm module.
  await copy('node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js','ui/unicorn_aarch64.js');
  return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildBrowser();
