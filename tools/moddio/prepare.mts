/**
 * Make moddio/ ready for `moddio dev|test|publish` (the modd.io port, moddio/sim.ts).
 *
 *   npm run moddio:prepare
 *
 * Writes (all build output, gitignored):
 *   moddio/gen/payload.ts     doomsim.wasm and the deathmatch rotation's map lumps, base64,
 *                             for the sim bundle (a sim may not fetch)
 *   moddio/assets/            what the page fetches: freedm-lite.wad, doomsim.wasm, the
 *                             rotation's maps/<MAP>.map.wad + art paks, the licences
 *   moddio/client/style.css   the game's CSS (the moddio client bundle carries no CSS imports)
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Wad } from '../../src/wad/index.js';
import { mapPwad } from '../../src/sim/pwad.js';
import { ROTATIONS } from '../../src/sim/maps.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.join(ROOT, 'moddio');
const PUB = path.join(ROOT, 'public');
const rotation = ROTATIONS.deathmatch;

// ---- the sim's payload
mkdirSync(path.join(OUT, 'gen'), { recursive: true });
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const maps: Record<string, string> = {};
for (const name of rotation) maps[name] = b64(mapPwad(new Wad(readFileSync(path.join(PUB, 'maps', `${name}.map.wad`))), name));
writeFileSync(path.join(OUT, 'gen', 'payload.ts'),
  '// Written by tools/moddio/prepare.mts: do not edit.\n' +
  `export const WASM = ${JSON.stringify(b64(readFileSync(path.join(PUB, 'doomsim.wasm'))))};\n` +
  `export const MAPS: Record<string, string> = ${JSON.stringify(maps)};\n`);

// ---- the page's files
const A = path.join(OUT, 'assets');
rmSync(A, { recursive: true, force: true });
mkdirSync(path.join(A, 'maps'), { recursive: true });
for (const f of ['freedm-lite.wad', 'doomsim.wasm']) copyFileSync(path.join(PUB, f), path.join(A, f));
for (const name of rotation) {
  for (const f of [`${name}.map.wad`, `${name}.wad`]) if (existsSync(path.join(PUB, 'maps', f))) copyFileSync(path.join(PUB, 'maps', f), path.join(A, 'maps', f));
}
copyFileSync(path.join(ROOT, 'LICENSE'), path.join(A, 'LICENSE.txt'));
copyFileSync(path.join(ROOT, 'assets', 'COPYING-FREEDOOM.txt'), path.join(A, 'COPYING-FREEDOOM.txt'));
copyFileSync(path.join(ROOT, 'assets', 'CREDITS-FREEDOOM.txt'), path.join(A, 'CREDITS-FREEDOOM.txt'));

// ---- CSS
const css = ['src/hud/hud.css', 'src/input/touch.css', 'src/menu/menu.css'].map((f) => `/* ${f} */\n${readFileSync(path.join(ROOT, f), 'utf8')}`).join('\n');
writeFileSync(path.join(OUT, 'client', 'style.css'), css);
console.log(`moddio/ prepared: ${rotation.join(', ')}`);
