import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import {
  bal,
  blockHeight,
  latestBlockhash,
  price,
  rpc,
  send,
  tx,
} from '../_shared/cdp-solana-payout.ts';

const DELAY = 60_000;
const REWARDS = [12, 10, 8, 6, 4];
const json = (body: unknown, status = 200) => Response.json(body, { status });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (Deno.env.get('SPARKD_RUNNER_PAYOUT_ENABLED') === 'false')
    return json({ error: 'Runner payouts disabled' }, 404);
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const keyId = Deno.env.get('CDP_API_KEY_ID');
  const keySecret = Deno.env.get('CDP_API_KEY_SECRET');
  const walletSecret = Deno.env.get('CDP_WALLET_SECRET');
  if (!url || !serviceKey || !keyId || !keySecret || !walletSecret)
    return json({ error: 'Payout configuration unavailable' }, 503);
  const db = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const auth = await db.rpc('verify_meme_week_payout_cron', {
    p_token: req.headers.get('x-sparkd-cron-key') || '',
  });
  if (auth.data !== true) return json({ error: 'Unauthorized' }, 401);

  try {
    // SQL enforces the closing time in Central Time, including DST.
    const due = await db
      .from('sparkd_runner_weeks')
      .select('week_start')
      .order('week_start');
    if (due.error) throw due.error;
    for (const { week_start } of due.data) {
      const frozen = await db.rpc('sparkd_runner_freeze_podium', {
        p_week: week_start,
      });
      if (
        frozen.error &&
        frozen.error.message !== 'Competition replay window is still open'
      )
        throw frozen.error;
    }

    const claim = await db.rpc('sparkd_runner_claim_payout').maybeSingle();
    if (claim.error) throw claim.error;
    const job = claim.data;
    if (!job) return json({ status: 'idle' });

    async function update(fields: Record<string, unknown>) {
      const result = await db
        .from('sparkd_runner_payout_jobs')
        .update(fields)
        .eq('id', job.id)
        .eq('lease', job.lease)
        .select('id')
        .maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) throw Error('Payout lease expired');
    }
    const retry = () => new Date(Date.now() + DELAY).toISOString();
    if (job.reward_usd !== REWARDS[job.place - 1])
      throw Error('Invalid reward');
    if (job.signature) {
      const result = await rpc('getSignatureStatuses', [
        [job.signature],
        { searchTransactionHistory: true },
      ]);
      const status = result?.value?.[0];
      if (status?.confirmationStatus === 'finalized') {
        if (!status.err) await update({ state: 'paid' });
        else
          await update({
            signature: null,
            prepared_transaction: null,
            idempotency_key: null,
            last_valid_block_height: null,
            retry_at: retry(),
          });
      } else if (
        !status &&
        (await blockHeight()) > Number(job.last_valid_block_height) + 150
      ) {
        await update({ state: 'review' });
      } else {
        await update({ retry_at: retry() });
      }
      return json({ status: 'checked', jobId: job.id });
    }

    let prepared = job.prepared_transaction as string | null;
    let key = job.idempotency_key as string | null;
    let amount = Number(job.amount_lamports);
    if (!prepared) {
      if (!amount)
        amount = Math.max(
          1,
          Math.round((job.reward_usd / (await price())) * 1e9),
        );
      if ((await bal()) < amount + 5_000_000)
        throw Error('Treasury balance too low');
      const latest = await latestBlockhash();
      prepared = tx(job.wallet, amount, latest.blockhash);
      key = crypto.randomUUID();
      await update({
        prepared_transaction: prepared,
        idempotency_key: key,
        amount_lamports: amount,
        last_valid_block_height: latest.lastValidBlockHeight,
      });
    }

    // Retries submit the exact same payload with the same provider key. An
    // uncertain expired transaction needs reconciliation before a new send.
    if (!key) throw Error('Missing payout idempotency key');
    try {
      const signature = await send(
        keyId,
        keySecret,
        walletSecret,
        prepared,
        key,
      );
      await update({ signature, retry_at: retry() });
      return json({ status: 'broadcast', jobId: job.id });
    } catch (error) {
      if (
        job.last_valid_block_height &&
        (await blockHeight()) > Number(job.last_valid_block_height) + 150
      ) {
        await update({ state: 'review' });
        return json({ status: 'review', jobId: job.id });
      }
      throw error;
    }
  } catch {
    return json({ error: 'Runner payout retry pending' }, 503);
  }
});
