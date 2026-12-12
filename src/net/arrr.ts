/**
 * The arrr.fun / indie.fun transport: NetSession (arrr-network's lockstep) as a GameNet.
 * Ticks come as DoomStates (a world handle in this page's wasm); their views are copied
 * out of wasm memory only when the game asks for them.
 */
import { lockstep, type IdentitySession } from 'arrr-network';
import { encodeCmd, type DoomApp, type DoomState } from '../sim/doomsim.js';
import { NetSession } from './session.js';
import { APP_ID, API_KEY } from '../menu/rooms.js';
import type { GameNet, NetHooks, RenderTimes, TickData } from './types.js';

export interface ArrrOptions {
  room: string;
  central?: string;
  nodeUrl?: string;
  playerId: string;
  playerName: string;
  identity?: IdentitySession;
  offline: boolean;
  snapshotEvery: number;
}

function tickData(app: DoomApp, s: DoomState): TickData {
  const sim = app.sim;
  return {
    ids: s.ids,
    ev: s.ev,
    mobjs: () => sim.mobjs(s.h),
    rows: () => sim.players(s.h),
    sectors: () => sim.sectors(s.h),
    match: () => sim.match(s.h),
    player: (slot) => (slot >= 0 ? sim.player(s.h, slot) : null),
    lines: () => sim.lines(s.h),
  };
}

export class ArrrNet implements GameNet {
  readonly session: NetSession;
  onAppMessage: GameNet['onAppMessage'] = null;
  onJoin: GameNet['onJoin'] = null;
  readonly appMessages = true;

  constructor(o: ArrrOptions, hooks: NetHooks) {
    this.session = new NetSession({
      app: hooks.app,
      room: o.room,
      appId: APP_ID,
      apiKey: API_KEY,
      centralServiceUrl: o.central,
      nodeUrl: o.nodeUrl,
      playerId: o.playerId,
      playerName: o.playerName,
      ...(o.identity ? { identity: o.identity } : {}),
      offline: o.offline,
      snapshotEvery: o.snapshotEvery,
      makeInput: (ctx?: lockstep.SimContext) => encodeCmd(hooks.makeInput(ctx?.frame)),
      onConfirmedTick: (s, f) => hooks.onConfirmedTick(tickData(hooks.app, s), f),
      onPredictedTick: (s, f) => hooks.onPredictedTick(tickData(hooks.app, s), f),
    });
    this.session.onAppMessage = (p, d) => this.onAppMessage?.(p, d);
    this.session.onJoin = (p, n) => this.onJoin?.(p, n);
  }

  get playerId(): string { return this.session.playerId; }
  get offline(): boolean { return this.session.offline; }
  get statusText(): string { return this.session.statusText; }
  get connected(): boolean { return this.session.lockstep.connected; }
  get frame(): number { return this.session.lockstep.frame; }
  get roundTripMs(): number | null { return this.session.lockstep.roundTripMs; }
  get catchingUp(): boolean { return this.session.lockstep.catchup.active; }

  start(): Promise<void> { return this.session.start(); }
  leave(): void { this.session.leave(); }
  view(now: number): RenderTimes | null { return lockstep.renderTimes(this.session.lockstep.view(now)); }
  hashAt(frame: number): number | undefined { return this.session.lockstep.world.hashAt(frame); }
  sendAppMessage(data: unknown): boolean { return this.session.sendAppMessage(data); }
  stats(): Record<string, unknown> { return { ...this.session.stats() }; }
}
