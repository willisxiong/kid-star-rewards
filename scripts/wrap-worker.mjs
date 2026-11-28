// After `astro build`, move the generated Worker aside and write a thin entry
// that forwards fetch to it and also exports the cron `scheduled` handler.
// Astro 5 + @astrojs/cloudflare 12.6.13 emits `export { entry as default }`
// whose default is `{ fetch }`. This script does not replace that fetch.

import { access, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const workerDir = path.join(root, 'dist', '_worker.js');
const indexPath = path.join(workerDir, 'index.js');
const astroEntryPath = path.join(workerDir, 'astro-entry.js');
const scheduledPath = path.join(workerDir, 'scheduled.js');
const MARKER = 'KID_STAR_SCHEDULED_WRAPPER';

const indexSource = await readFile(indexPath, 'utf8');
if (indexSource.includes(MARKER)) {
  console.log('wrap-worker: entry already wraps fetch and scheduled');
} else {
  await rename(indexPath, astroEntryPath);
}

await access(astroEntryPath);

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'server', 'scheduled.ts')],
  outfile: scheduledPath,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  legalComments: 'none',
});

const wrapper = `// ${MARKER}
// Forwards fetch to the Astro-generated worker and exports the minute cron handler.
import astroWorker from './astro-entry.js';
import { scheduled } from './scheduled.js';

export default {
  fetch(request, env, ctx) {
    return astroWorker.fetch(request, env, ctx);
  },
  scheduled,
};

export { scheduled };
`;

await writeFile(indexPath, wrapper);
console.log('wrap-worker: dist/_worker.js/index.js forwards fetch and exports scheduled');
