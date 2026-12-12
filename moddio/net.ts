/**
 * The modd.io transport: the match (src/game/game.ts) over the moddio SDK.
 *
 * The sim (moddio/sim.ts) runs in the SDK's Web Worker with the netcode and the room
 * connection; the worker posts each confirmed and predicted tick's render data (the
 * sim's render(): the world's views, base64) and this file hands every one of them to
 * the game as a TickData - the same rings, interpolation and events as the arrr build.
 * The render clock is the SDK's (game.rv), read once per drawn frame.
 */
import { onChat, playInWorker, type WorkerGame } from '@moddio/client/browser';
import { decodeI32 } from './b64.js';
import type { DoomView } from './sim.js';
import type { GameNet, NetHooks, RenderTimes, TickData } from '../src/net/types.js';

/** One-shot buttons (moddio/sim.ts PULSE): sent with a pulse number the sim counts once. */
const PULSE = 0xf0 | (1 << 8) | (1 << 9);
const EMPTY = new Int32Array(0);

function tickData(v: DoomView): TickData {
  let mo: Int32Array | null = null, rw: Int32Array | null = null, se: Int32Array | null = null, ma: Int32Array | null = null;
  const pvs = new Map<number, Int32Array>();
  return {
    ids: v.ids,
    ev: v.ev ? decodeI32(v.ev) : EMPTY,
    names: v.names,
    carriesLines: !!v.li,
    mobjs: () => (mo ??= decodeI32(v.mo)),
    rows: () => (rw ??= decodeI32(v.rw)),
    sectors: () => (se ??= decodeI32(v.se)),
    match: () => (ma ??= decodeI32(v.ma)),
    player(slot) {
      let p = pvs.get(slot);
      if (!p) {
        const s = v.pv?.[slot];
        if (!s) return null;
        p = decodeI32(s);
        pvs.set(slot, p);
      }
      return p;
    },
    lines: () => (v.li ? decodeI32(v.li) : null),
    sentAngle: (slot) => v.ca?.[slot],
  };
}

export class ModdioNet implements GameNet {
  private game: WorkerGame<DoomView> | null = null;
  private status = 'Connecting';
  /** the last one-shot press and its number (input `q`), kept in every input until the next press */
  private pulse = 0;
  private pulseSeq = 0;
  private stopChat: (() => void) | null = null;
  readonly offline = false;
  readonly appMessages = false;
  readonly catchingUp = false;
  onAppMessage: GameNet['onAppMessage'] = null;
  onJoin: GameNet['onJoin'] = null;

  constructor(private readonly hooks: NetHooks) {}

  get playerId(): string { return this.game?.player ?? ''; }
  get statusText(): string { return this.status; }
  get connected(): boolean { return !!this.game && !this.game.refused; }
  get frame(): number { return this.game?.frame ?? -1; }
  get roundTripMs(): number | null { return this.game?.inspect().report.pingMs ?? null; }

  /**
   * The cmd as the sim's input shape. Input.cmd() reports a weapon key or wheel step once;
   * the input is sampled every few ms but sent only at the worker's beat, so the press is
   * kept in the input with a new pulse number until the next press. The sim counts a pulse
   * on the first input with its number only, so later inputs carrying it (a movement key
   * changing the input meanwhile) never press it again, and no beat can miss it.
   */
  private sample(): { a: number; p: number; f: number; s: number; b: number; q: number } {
    const c = this.hooks.makeInput();
    if (c.buttons & PULSE) { this.pulse = c.buttons & PULSE; this.pulseSeq = (this.pulseSeq + 1) & 0xff; }
    return { a: c.angle & 0xffff, p: c.pitch, f: c.forward, s: c.side, b: (c.buttons & ~PULSE) | this.pulse, q: this.pulseSeq };
  }

  async start(): Promise<void> {
    const game = await playInWorker<DoomView>({
      input: () => this.sample(),
      onRefused: (r) => { this.status = r.message || 'Refused by the room'; },
    });
    this.game = game;
    this.status = 'Connected';
    game.worker.addEventListener('message', (e: MessageEvent) => {
      const m = e.data as { t?: string; which?: string; views?: [number, DoomView | null][] };
      if (m?.t !== 'views' || !m.views) return;
      const confirmed = m.which === 'confirmed';
      for (const [f, v] of m.views) {
        if (!v) continue;
        try {
          const d = tickData(v);
          if (confirmed) this.hooks.onConfirmedTick(d, f); else this.hooks.onPredictedTick(d, f);
        } catch (err) { console.error(err); }
      }
    });
    // modd.io's room chat, shown in the game's own message log
    this.stopChat = onChat((msg) => { this.onAppMessage?.(msg.player, { n: msg.name, say: msg.text }); });
  }

  leave(): void {
    this.stopChat?.();
    this.game?.stop();
    this.game = null;
  }

  view(now: number): RenderTimes | null {
    const g = this.game;
    if (!g) return null;
    g.frameView(now);   // keeps the SDK's self clock in step and tells the worker what is drawn
    const v = g.rv.view(now) as { ready: boolean; frame: number; alpha: number; predicted: boolean; predictedFrame: number; selfAlpha: number };
    if (!v.ready) return null;
    const pf = v.predictedFrame >= 0 ? v.predictedFrame : v.frame;
    return { others: v.frame + v.alpha, self: pf - 1 + v.selfAlpha, drawSelfFromPrediction: v.predicted === true };
  }

  hashAt(frame: number): number | undefined { return this.game?.inspect().hashAt(frame); }
  sendAppMessage(): boolean { return false; }

  stats(): Record<string, unknown> {
    const i = this.game?.inspect();
    return { room: this.game?.room ?? '', offline: false, connected: this.connected, tickRate: 35, frame: this.frame, rtt: this.roundTripMs, report: i?.report ?? null, stats: i?.stats ?? null };
  }
}
