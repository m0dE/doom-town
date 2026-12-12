/**
 * Doom Town on modd.io: boot straight into a deathmatch room (the platform picks the
 * server and shows its player list and chat beside the game). The match is the same
 * code as the arrr.fun build (src/game/game.ts); only the network differs
 * (moddio/net.ts, the sim in the SDK's worker).
 */
import { setAssetBase, onAssetProgress } from '../../src/game/assets.js';
import { drawTitle } from '../../src/menu/title.js';
import { prefs } from '../../src/menu/prefs.js';
import { initTouchMode } from '../../src/input/touch.js';
import { Game } from '../../src/game/game.js';
import { ModdioNet } from '../net.js';

// modd.io serves the game's files under assets/, beside the page
setAssetBase('assets/');

const $ = (id: string): HTMLElement => document.getElementById(id)!;
const logo = $('logo') as HTMLCanvasElement;
const size = drawTitle(logo);
const k = Math.max(1, Math.min(3, Math.floor((innerWidth * 0.8) / size.w)));
logo.style.width = `${size.w * k}px`;
logo.style.height = `${size.h * k}px`;

const bar = $('bar'), label = $('label');
const show = (text: string, frac: number): void => { label.textContent = text; bar.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`; };
onAssetProgress((text, frac) => show(text, frac * 0.6));

initTouchMode();

async function boot(): Promise<void> {
  const p = prefs();
  const game = await Game.start({
    room: 'moddio',
    offline: false,
    name: p.name,
    color: p.color,
    host: $('view'),
    hud: $('hud'),
    net: (hooks) => new ModdioNet(hooks),
  }, (text, frac) => show(text, 0.6 + frac * 0.4));
  $('boot').classList.add('hidden');
  (window as unknown as { __game?: Game }).__game = game;
}

boot().catch((err) => {
  console.error(err);
  $('err').textContent = `Doom Town could not start: ${err instanceof Error ? err.message : String(err)}`;
});
