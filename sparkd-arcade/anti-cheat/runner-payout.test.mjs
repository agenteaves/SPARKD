import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
const source = stripTypeScriptTypes(
  await readFile(
    new URL(
      '../../supabase/functions/runner-auto-payout/index.ts',
      import.meta.url,
    ),
    'utf8',
  ),
).replace(/^import[\s\S]*?;\n/gm, '');
let handler,
  job,
  observed = [],
  chainState;
const client = {
  from(table) {
    if (table === 'sparkd_runner_weeks')
      return {
        select: () => ({
          order: async () => ({ data: [{ week_start: '2026-12-07' }] }),
        }),
      };
    return {
      update: (fields) => ({
        eq: () => ({
          eq: () => ({
            select: () => ({
              maybeSingle: async () => {
                Object.assign(job, fields);
                return { data: { id: job.id } };
              },
            }),
          }),
        }),
      }),
    };
  },
  rpc(name) {
    if (name === 'verify_meme_week_payout_cron')
      return Promise.resolve({ data: true });
    if (name === 'sparkd_runner_freeze_podium')
      return Promise.resolve({ data: 1 });
    if (name === 'sparkd_runner_claim_payout')
      return { maybeSingle: async () => ({ data: { ...job } }) };
    throw Error(name);
  },
};
job = { id: 'job', lease: 'lease', wallet: 'wallet', place: 1, reward_usd: 12 };
vm.runInNewContext(source, {
  Deno: {
    env: {
      get: (name) =>
        name === 'SPARKD_RUNNER_PAYOUT_ENABLED' ? 'true' : 'mock',
    },
    serve: (fn) => {
      handler = fn;
    },
  },
  Response,
  crypto,
  createClient: () => client,
  bal: async () => 1e9,
  price: async () => 100,
  latestBlockhash: async () => ({
    blockhash: 'block',
    lastValidBlockHeight: 500,
  }),
  tx: () => 'payload',
  blockHeight: async () => 400,
  rpc: async () => ({ value: [chainState] }),
  send: async (_id, _sec, _wallet, payload, key) => {
    observed.push([payload, key]);
    if (observed.length === 1) throw Error('response lost');
    return 'signature';
  },
});
const request = new Request('http://local', { method: 'POST' });
assert.equal((await handler(request)).status, 503);
assert.equal(job.prepared_transaction, 'payload');
assert.equal((await handler(request)).status, 200);
assert.deepEqual(observed[0], observed[1]);
assert.equal(job.signature, 'signature');
chainState = { confirmationStatus: 'finalized', err: null };
assert.equal((await handler(request)).status, 200);
assert.equal(job.state, 'paid');
assert.equal(observed.length, 2);
console.log(
  'Payout worker preserved payload and key across a lost response and completed only after finalization.',
);
