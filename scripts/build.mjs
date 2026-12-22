import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

await rm('dist/extension', { recursive: true, force: true });
await mkdir('dist/extension', { recursive: true });
await mkdir('dist/helper', { recursive: true });
for (const file of ['manifest.json', 'popup.html', 'popup.css', 'tokens.css']) {
  await cp(`extension/${file}`, `dist/extension/${file}`);
}
await cp('extension/icons', 'dist/extension/icons', { recursive: true });

const browser = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome120', 'edge120'],
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
};

await Promise.all([
  build({ ...browser, entryPoints: ['src/background/index.ts'], outfile: 'dist/extension/background.js' }),
  build({ ...browser, entryPoints: ['src/content/index.ts'], outfile: 'dist/extension/content.js' }),
  build({ ...browser, entryPoints: ['src/popup/index.ts'], outfile: 'dist/extension/popup.js' }),
  build({
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'info',
    entryPoints: ['src/helper/server.ts'],
    outfile: 'dist/helper/server.mjs',
  }),
]);

console.log('Built loadable dist/extension and dist/helper/server.mjs');
