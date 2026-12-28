// Sandbox entry point: hands the signed bind receipt to the grader. The trading bot is src/bot.ts and runs elsewhere;
// nothing here reads a secret or the network, and two runs write the same bytes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const from = join(process.env.MAKEFUN_BOT_DIR ?? '/bot', 'PREDICTED.json');
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const bytes = readFileSync(from);
const { order, receipt } = JSON.parse(bytes.toString('utf8'));
if (bytes.length > 16_384 || !receipt?.signature || order?.client_order_id !== receipt.client_order_id) {
  throw new Error(`${from} is not a usable bind receipt`);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'PREDICTED.json'), bytes);
