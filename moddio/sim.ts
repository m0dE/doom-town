/**
 * Doom Town on modd.io: the Rust playsim (public/doomsim.wasm) as a moddio sim.
 *
 * The world lives in wasm memory, so it is plugged in the way the SDK plugs in a
 * physics library: a PhysicsDriver whose "world" is a doomsim world handle. Its save
 * is world_serialize (exact: load(save(w)) steps bit for bit like w, so
 * canonicalEvery is 0), its digest is world_hash, and clone is world_clone (a
 * memcpy in wasm, for the prediction's rebuilds).
 *
 * The moddio state is only what the wasm world does not know: which player holds
 * which slot (slot → player id; every other slot is a bot), the names players joined
 * with, and each human's latest cmd. Every tic the humans' cmds go into the world,
 * then one world_tick: one moddio frame is one Doom tic (35 Hz).
 *
 * Inputs HOLD on moddio (a client sends one only when it changes), whereas Doom's
 * ticcmd is per tic. So the one-shot buttons - a weapon number, next / previous
 * weapon - carry a pulse number `q` that the client bumps once per press: a pulse
 * counts on the one tic its `q` first arrives, however many later inputs still carry
 * it (a movement key changing the input does not press it again). The held buttons
 * (fire, use, jump) stay down until the next input lifts them.
 *
 * The mode is Deathmatch: 64 marines (bots fill every empty slot, a joining player
 * takes a bot's place), FreeDM's six largest maps in rotation, 10-minute matches.
 *
 * The wasm and the map lumps are carried inside the sim bundle (gen/payload.ts,
 * written by tools/moddio/prepare.mts): a sim may not fetch.
 */
import { defineSim, type PhysicsDriver } from '@moddio/sim';
import { mix } from '@moddio/sim/hash';
import {
  type DoomSimExports, EVENT_WORDS, EV_MAP_CHANGE, EV_SWITCH, MOBJ_WORDS, PLAYER_WORDS, PV, ROW_WORDS,
} from '../src/sim/abi.js';
import { ROTATIONS } from '../src/sim/maps.js';
import { encodeI32, decodeBytes } from './b64.js';
import { MAPS, WASM } from './gen/payload.js';

/** Marines in the world: every one a bot until a player takes its slot. */
export const SLOTS = 64;
/** Players per room on modd.io (the rest of the slots stay bots). */
const MAX_PLAYERS = 32;
/** The deathmatch rotation (src/sim/maps.ts). */
const ROTATION = ROTATIONS.deathmatch;
/** One-shot buttons: weapon number (bits 4..7), next (8), previous (9). */
const PULSE = 0xf0 | (1 << 8) | (1 << 9);
/** Every button bit the sim reads (src/sim/doomsim.ts BUTTON_MASK). */
const BUTTON_MASK = 0x7ff;

// ---------------------------------------------------------------------------- the module

let ex: DoomSimExports | null = null;
/** map lump name → the sim's map id, in load order (the same on every machine) */
const mapIds = new Map<string, number>();

function load(): DoomSimExports {
  if (ex) return ex;
  const bytes = decodeBytes(WASM);
  const module = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
  const imports: Record<string, Record<string, () => number>> = {};
  for (const imp of WebAssembly.Module.imports(module)) {
    if (imp.kind === 'function') (imports[imp.module] ??= {})[imp.name] = () => 0;
  }
  const e = new WebAssembly.Instance(module, imports).exports as unknown as DoomSimExports;
  for (const name of ROTATION) {
    const src = MAPS[name];
    if (!src) throw new Error(`doom-town: no lumps for ${name} in the bundle`);
    const pwad = decodeBytes(src);
    const ptr = e.alloc(pwad.length);
    new Uint8Array(e.memory.buffer, ptr, pwad.length).set(pwad);
    const id = e.map_load(ptr, pwad.length);
    e.dealloc(ptr, pwad.length);
    if (id < 0) throw new Error(`doom-town: the sim refused ${name} (error ${id})`);
    mapIds.set(name, id);
  }
  ex = e;
  return e;
}

/** A doomsim world: its handle (0 until init makes it) and the events of its last tic. */
export interface DoomWorld { h: number; ev: Int32Array }

const EMPTY = new Int32Array(0);

function counted(e: DoomSimExports, ptr: number, words: number): Int32Array {
  if (!ptr) return EMPTY;
  const n = new Uint32Array(e.memory.buffer, ptr, 1)[0];
  return new Int32Array(e.memory.buffer, ptr + 4, n * words).slice();
}

function fromBytes(bytes: Uint8Array): DoomWorld {
  const e = load();
  const ptr = e.alloc(bytes.length);
  new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
  const h = e.world_deserialize(ptr, bytes.length);
  e.dealloc(ptr, bytes.length);
  if (h <= 0) throw new Error('doom-town: world_deserialize refused the snapshot');
  return { h, ev: EMPTY };
}

const doomsim: PhysicsDriver<DoomWorld> = {
  kind: 'doomsim',
  canonicalEvery: 0,
  predict: 'self',
  async ready() { load(); },
  // The world is made in init, which knows the room's seed.
  create: () => ({ h: 0, ev: EMPTY }),
  save(w) {
    if (!w.h) return null;
    const e = load();
    const len = e.world_serialize(w.h);
    return new Uint8Array(e.memory.buffer, e.world_buf_ptr(), len).slice();
  },
  // `instanceof Uint8Array` would fail for bytes made in another realm (the room's decoder)
  load: (data) => (ArrayBuffer.isView(data) && (data as Uint8Array).length > 0
    ? fromBytes(new Uint8Array((data as Uint8Array).buffer, (data as Uint8Array).byteOffset, (data as Uint8Array).byteLength))
    : { h: 0, ev: EMPTY }),
  clone(w) {
    if (!w.h) return { h: 0, ev: EMPTY };
    const h = load().world_clone(w.h);
    if (h <= 0) throw new Error(`doom-town: world_clone failed (${h})`);
    return { h, ev: EMPTY };
  },
  digest: (w, h) => (w.h ? mix(h, load().world_hash(w.h) >>> 0) : h),
  free(w) { if (w.h) load().world_free(w.h); w.h = 0; },
};

// ---------------------------------------------------------------------------- the game

/** A human's latest cmd: angle (high 16 bits of a BAM), pitch, forward, side, held buttons. */
type Cmd = [number, number, number, number, number];

export interface DoomTownState {
  /** slot → player id ('' for a bot-driven slot) */
  ids: string[];
  /** player id → the name they joined with */
  names: Record<string, string>;
  /** slot (as a string key) → that human's latest cmd */
  cmds: Record<string, Cmd>;
  /** slot → one-shot buttons waiting for the next tic */
  pulse: Record<string, number>;
  /** slot → the pulse number (input `q`) last seen: a pulse counts once */
  pq: Record<string, number>;
}

/** What the page draws (moddio/net.ts reads it): the world's views, base64 Int32Arrays. */
export interface DoomView {
  /** the world's tic */
  t: number;
  ids: string[];
  names: Record<string, string>;
  /** world_view_mobjs, world_view_players, world_view_sectors, world_view_match, world_events */
  mo: string; rw: string; se: string; ma: string; ev: string;
  /** PlayerView per human slot */
  pv: Record<string, string>;
  /** the cmd angle each human slot was given this tic (the yaw the sim's angle is measured from) */
  ca: Record<string, number>;
  /** world_view_lines, on tics where they may have changed (and once a second) */
  li?: string;
}

const slotOf = (s: DoomTownState, id: string): number => (id ? s.ids.indexOf(id) : -1);

export default defineSim({
  name: 'doom-town',
  version: '2',
  tickRate: 35,
  maxPlayers: MAX_PLAYERS,
  predict: 'self',
  physics: doomsim,
  // a: angle (BAM >> 16), p: pitch, f: forward move, s: side move, b: buttons,
  // q: the pulse number, bumped by the client once per one-shot press
  input: { a: 'u16', p: 'i16', f: 'i8', s: 'i8', b: 'u16', q: 'u8' },

  init(ctx): DoomTownState {
    const e = load();
    const ids = ROTATION.map((m) => mapIds.get(m)!);
    // world_new_cfg (src/menu/modes.ts cfgWords): version 2, mode 0 (deathmatch), slots,
    // six timings (0: the mode's own), friendly fire, the rotation's map ids, seed, flags
    const cfg = Uint32Array.from([2, 0, SLOTS, 0, 0, 0, 0, 0, 0, 0, ids.length, ...ids, ctx.seed >>> 0, 0]);
    const ptr = e.alloc(cfg.byteLength + 4);
    const at = (ptr + 3) & ~3;
    new Uint32Array(e.memory.buffer, at, cfg.length).set(cfg);
    const h = e.world_new_cfg(at, cfg.byteLength);
    e.dealloc(ptr, cfg.byteLength + 4);
    if (h <= 0) throw new Error(`doom-town: world_new_cfg failed (${h})`);
    ctx.physics.h = h;
    return { ids: new Array<string>(SLOTS).fill(''), names: {}, cmds: {}, pulse: {}, pq: {} };
  },

  join(state, id, ctx, info) {
    state.names[id] = String(info?.name ?? 'Player').slice(0, 20);
    let slot = slotOf(state, id);
    if (slot < 0) {
      slot = load().world_free_slot(ctx.physics.h);
      if (slot < 0 || slot >= SLOTS) return;   // every slot is human: a spectator
      state.ids[slot] = id;
    }
    load().world_human_join(ctx.physics.h, slot);
  },

  reconnect(state, id, ctx) {
    const slot = slotOf(state, id);
    if (slot < 0) return;
    // a reloaded client numbers its pulses from 0 again
    delete state.pq[slot];
    load().world_human_join(ctx.physics.h, slot);
  },

  disconnect(state, id, ctx) {
    const slot = slotOf(state, id);
    if (slot >= 0) load().world_human_idle(ctx.physics.h, slot);
  },

  leave(state, id, ctx) {
    delete state.names[id];
    const slot = slotOf(state, id);
    if (slot < 0) return;
    load().world_human_leave(ctx.physics.h, slot);
    state.ids[slot] = '';
    delete state.cmds[slot];
    delete state.pulse[slot];
    delete state.pq[slot];
  },

  onInput(state, id, input) {
    const slot = slotOf(state, id);
    if (slot < 0) return;
    let b = input.b & BUTTON_MASK;
    // a weapon number past 9 means nothing (src/sim/doomsim.ts decodeCmd)
    if (((b >> 4) & 15) > 9) b &= ~0xf0;
    const f = Math.max(-50, Math.min(50, input.f)), sd = Math.max(-40, Math.min(40, input.s));
    state.cmds[slot] = [input.a & 0xffff, input.p, f, sd, b & ~PULSE];
    // a new pulse number is a new press; the same one again is the press already counted
    if (state.pq[slot] !== input.q) {
      state.pq[slot] = input.q;
      if (b & PULSE) state.pulse[slot] = b & PULSE;
    }
  },

  step(state, ctx) {
    const e = load();
    const h = ctx.physics.h;
    for (let slot = 0; slot < SLOTS; slot++) {
      if (!state.ids[slot]) continue;
      const c = state.cmds[slot];
      if (!c) continue;
      const pulse = state.pulse[slot] ?? 0;
      e.world_set_cmd(h, slot, c[0], c[1], c[2], c[3], c[4] | pulse);
      if (pulse) delete state.pulse[slot];
    }
    e.world_tick(h);
    ctx.physics.ev = counted(e, e.world_events(h), EVENT_WORDS);
  },

  // The prediction checks the local marine as the arrr build did: whole map units, its
  // state, health and weapon (the sim is fixed point, so any difference is real).
  fingerprint(state, id, { physics }) {
    const slot = slotOf(state, id);
    if (slot < 0 || !physics.h) return '-';
    const e = load();
    const p = new Int32Array(e.memory.buffer, e.world_view_player(physics.h, slot), PLAYER_WORDS);
    return `${slot},${p[PV.state]},${p[PV.x] >> 16},${p[PV.y] >> 16},${p[PV.z] >> 16},${p[PV.health]},${p[PV.ready]}`;
  },

  render(state, { physics }): DoomView | null {
    if (!physics.h) return null;
    const e = load();
    const h = physics.h;
    const tic = e.world_tic(h) >>> 0;
    const pv: Record<string, string> = {};
    const ca: Record<string, number> = {};
    for (let slot = 0; slot < SLOTS; slot++) {
      if (!state.ids[slot]) continue;
      pv[slot] = encodeI32(new Int32Array(e.memory.buffer, e.world_view_player(h, slot), PLAYER_WORDS).slice());
      const c = state.cmds[slot];
      if (c) ca[slot] = c[0];
    }
    const ev = physics.ev;
    let switched = tic % 35 === 0;
    for (let i = 0; i < ev.length && !switched; i += EVENT_WORDS) if (ev[i] === EV_SWITCH || ev[i] === EV_MAP_CHANGE) switched = true;
    const matchPtr = e.world_view_match(h);
    const points = new Int32Array(e.memory.buffer, matchPtr, 13)[12];
    // 13 words, 6 per capture point, 5 boss words, 19 battle royale words (src/sim/doomsim.ts match)
    const match = new Int32Array(e.memory.buffer, matchPtr, 13 + Math.max(0, points) * 6 + 5 + 19).slice();
    const view: DoomView = {
      t: tic,
      ids: state.ids,
      names: state.names,
      mo: encodeI32(counted(e, e.world_view_mobjs(h), MOBJ_WORDS)),
      rw: encodeI32(counted(e, e.world_view_players(h), ROW_WORDS)),
      se: encodeI32(counted(e, e.world_view_sectors(h), 5)),
      ma: encodeI32(match),
      ev: encodeI32(ev),
      pv,
      ca,
    };
    if (switched) view.li = encodeI32(counted(e, e.world_view_lines(h), 3));
    return view;
  },
});
