import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
import { jpegOutput } from './ios-jpeg.mjs';

await mkdir('public/fonts', { recursive: true });
for (const font of ['inter', 'nunito', 'jetbrains-mono']) {
  await copyFile('node_modules/@fontsource-variable/' + font + '/files/' + font + '-latin-wght-normal.woff2',
    'public/fonts/' + font + '.woff2');
}
await build({
  entryPoints: ['web/main.ts','web/auth-return.ts'], bundle: true, format: 'esm', target: 'es2022',
  outdir: 'public/ui', external: ['/fonts/*'], minify: true, legalComments: 'eof',
});

// Preserve the upstream UMD boundary. Only an iOS worker loads this GPL-2.0
// ARM64 provider. It contains the CPU's Wasm module.
await copyFile('node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js','public/ui/unicorn_aarch64.js');
await build({
  entryPoints:['web/ios-worker.mjs','web/import-worker.mjs'],bundle:true,format:'iife',target:'es2022',
  plugins:[jpegOutput],
  outdir:'public/ui',minify:true,legalComments:'eof',
});
