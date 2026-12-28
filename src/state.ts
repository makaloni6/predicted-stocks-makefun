// What must survive a restart. Written to a side file, flushed, then renamed, so a crash leaves the old or the new
// one and never half of either.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { OrderBody } from './api.ts';
import type { Mode } from './strategy.ts';

export interface State {
  version: 1;
  commit8: string;
  agentId: string;
  /** The next order number. Saved before the order is sent, so a number is never used twice. */
  next: number;
  /** An order sent whose answer was never seen. */
  pending: OrderBody | null;
  raceOpen: number;
  day: string;
  dayOpen: number;
  mode: Mode;
  /** Minute of the day's first basket buy, or null. */
  firstBuy: number | null;
  /** The basket is in for the day: nothing sold later is bought back. */
  entered: boolean;
  /** Whole-race record of what this bot's own orders did, to compare with the venue after a restart. */
  holdings: Record<string, number>;
  fills: number;
  equity: number;
  /** Refusals in a row today, per symbol and use. */
  refused: Record<string, number>;
  /** Why no new position may be opened until a person has looked, or null. */
  halt: string | null;
}

export function freshState(commit8: string, agentId: string, raceOpen: number): State {
  return { version: 1, commit8, agentId, next: 1, pending: null, raceOpen, day: '', dayOpen: 0, mode: 'trade', firstBuy: null, entered: false, holdings: {}, fills: 0, equity: raceOpen, refused: {}, halt: null };
}

export function readState(file: string): State | null {
  if (!existsSync(file)) return null;
  const s = JSON.parse(readFileSync(file, 'utf8')) as State;
  if (s.version !== 1 || !Number.isSafeInteger(s.next) || s.next < 1 || !(s.raceOpen > 0)) throw new Error(`${file} is not a usable state file`);
  return s;
}

export function writeState(file: string, s: State): void {
  mkdirSync(dirname(file), { recursive: true });
  const side = `${file}.tmp`;
  const fd = openSync(side, 'w');
  writeSync(fd, JSON.stringify(s, null, 2));
  fsyncSync(fd);
  closeSync(fd);
  renameSync(side, file);
}

/** One bot per state folder: a second one would use the same order numbers. */
export function takeLock(file: string): () => void {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8'));
    if (pid > 0 && pid !== process.pid && alive(pid)) throw new Error(`another bot is running (process ${pid}); stop it first`);
    rmSync(file);
  }
  writeFileSync(file, String(process.pid), { flag: 'wx' });
  return () => rmSync(file, { force: true });
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
