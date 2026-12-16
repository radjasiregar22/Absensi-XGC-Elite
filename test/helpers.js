import { readFileSync, readdirSync } from 'node:fs';
import { getPlatformProxy } from 'wrangler';

/** D1 lokal sungguhan (miniflare), kosong, dengan skema dari migrations/. */
export async function freshEnv() {
  const { env, dispose } = await getPlatformProxy({ configPath: 'wrangler.jsonc', persist: false });
  const stmts = readdirSync('migrations').sort()
    .flatMap((f) => readFileSync(`migrations/${f}`, 'utf8').replace(/^--.*$/gm, '').split(';'))
    .map((s) => s.trim()).filter(Boolean);
  await env.DB.batch(stmts.map((s) => env.DB.prepare(s)));
  return { env: { ...env, QR_SECRET: 'rahasia-tes' }, dispose };
}
