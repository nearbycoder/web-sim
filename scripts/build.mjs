import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
import { shell, callback, workers } from './browser-options.mjs';

await mkdir('public/fonts', { recursive: true });
for (const font of ['inter', 'nunito', 'jetbrains-mono']) {
  await copyFile('node_modules/@fontsource-variable/' + font + '/files/' + font + '-latin-wght-normal.woff2',
    'public/fonts/' + font + '.woff2');
}
await build(shell);
await build(callback);

// Preserve the upstream UMD boundary. Only an iOS worker loads this GPL-2.0
// ARM64 provider. It contains the CPU's Wasm module.
await copyFile('node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js','public/ui/unicorn_aarch64.js');
await build(workers);
