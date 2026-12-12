/**
 * What a match (src/game/game.ts) needs from the network, whichever one carries it:
 * arrr-network's lockstep (src/net/arrr.ts, over NetSession) or modd.io's
 * (moddio/net.ts, the sim in the SDK's Web Worker).
 *
 * Every tick reaches the game as a TickData: the world's views, read lazily (the arrr
 * build copies them out of wasm memory when asked; the moddio build has them already
 * decoded from the worker's render data).
 */
import type { Cmd, DoomApp } from '../sim/doomsim.js';

export interface TickData {
  /** slot → player id ('' for a bot-driven slot) */
  readonly ids: string[];
  /** events of this tick (EVENT_WORDS each) */
  readonly ev: Int32Array;
  /** names players joined with, when the transport knows them (moddio's join tickets) */
  readonly names?: Readonly<Record<string, string>>;
  mobjs(): Int32Array;
  rows(): Int32Array;
  sectors(): Int32Array;
  match(): Int32Array;
  /** A human slot's PlayerView (null when the transport has none for it). */
  player(slot: number): Int32Array | null;
  /** This tick carries line textures without a switch event (read them with lines()). */
  readonly carriesLines?: boolean;
  /** world_view_lines; null when this tick carries none (unchanged since the last). */
  lines(): Int32Array | null;
  /** The cmd angle the slot's input carried on this tick, if the transport knows it. */
  sentAngle?(slot: number): number | undefined;
}

export interface RenderTimes { others: number; self: number; drawSelfFromPrediction: boolean }

export interface NetHooks {
  app: DoomApp;
  /** the local cmd, sampled now (`frame`: the tick it is aimed at, when the transport knows) */
  makeInput(frame?: number): Cmd;
  onConfirmedTick(d: TickData, frame: number): void;
  onPredictedTick(d: TickData, frame: number): void;
}

export interface GameNet {
  /** our player id (known once start resolves, for a transport that is told it) */
  readonly playerId: string;
  readonly offline: boolean;
  readonly statusText: string;
  readonly connected: boolean;
  /** the newest confirmed frame */
  readonly frame: number;
  readonly roundTripMs: number | null;
  /** replaying history (a catch-up): events of these ticks happened before we were here */
  readonly catchingUp: boolean;
  /** whether the game's own chat and app messages travel (else the platform has the chat) */
  readonly appMessages: boolean;
  onAppMessage: ((player: string | null, data: unknown) => void) | null;
  onJoin: ((player: string, name: string) => void) | null;
  start(): Promise<void>;
  leave(): void;
  /** the render clock at `now` (one call per drawn frame) */
  view(now: number): RenderTimes | null;
  hashAt(frame: number): number | undefined;
  sendAppMessage(data: unknown): boolean;
  stats(): Record<string, unknown>;
}

export type NetFactory = (hooks: NetHooks) => GameNet;
