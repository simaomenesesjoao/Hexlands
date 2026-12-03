// Bundles the server (with the engine and npm dependencies) into dist/main.js, so production runs
// it with plain `node` instead of compiling TypeScript at startup with tsx.
//   node --enable-source-maps packages/server/dist/main.js
import { build } from 'esbuild';
import path from 'node:path';

const here = import.meta.dirname;

await build({
  entryPoints: [path.join(here, '../src/main.ts')],
  outfile: path.join(here, '../dist/main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
  // bundled CommonJS packages (ws, qrcode) still call require() for Node's built-in modules
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
});
