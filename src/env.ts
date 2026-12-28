// Settings from the environment or a git-ignored .env, and the checks that stand between a mistake and a real order.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Api } from './api.ts';
import { nyTime, tokyoTime } from './calendar.ts';

export const ROOT = join(import.meta.dirname, '..');
export const STATE_FILE = join(ROOT, 'state', 'state.json');
export const LOCK_FILE = join(ROOT, 'state', 'bot.lock');

export function loadEnv(): void {
  const file = join(ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is not set (put it in .env)`);
  return v;
}

/** The agent this entry is bound to, from the signed receipt. */
export function boundAgent(): { handle: string; agentId: string } {
  const d = JSON.parse(readFileSync(join(ROOT, 'PREDICTED.json'), 'utf8'));
  if (!/^agt_[a-z2-7]{26}$/.test(d.receipt?.agent_id ?? '') || !d.handle || d.handle.startsWith('<')) {
    throw new Error('PREDICTED.json holds no bound agent yet');
  }
  return { handle: d.handle, agentId: d.receipt.agent_id };
}

export function realApi(): Api {
  return new Api({ base: process.env.PREDICTED_API_URL?.trim() || undefined, key: need('CT_API_KEY') });
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** The commit in every order tag must be the submitted one, and the code that runs must be that commit's. */
export function checkedCommit(): string {
  const want = need('RACE_COMMIT8');
  const head = git('rev-parse', 'HEAD').slice(0, 8);
  if (want !== head) throw new Error(`RACE_COMMIT8 is ${want}, but this checkout is at ${head}`);
  if (git('status', '--porcelain') !== '') throw new Error('this checkout has changes that are not in the commit');
  return head;
}

export function logger(file: string): (line: string) => void {
  mkdirSync(join(ROOT, 'logs'), { recursive: true });
  const path = join(ROOT, 'logs', file);
  return (line) => {
    const text = `${tokyoTime(Date.now())} JST | ${nyTime(Date.now()).clock} NY  ${line}`;
    console.log(text);
    appendFileSync(path, `${text}\n`);
  };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
