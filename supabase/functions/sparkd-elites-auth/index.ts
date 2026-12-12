import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import bs58 from 'npm:bs58@6.0.0';
import nacl from 'npm:tweetnacl@1.0.3';
import {
  COMPETITION_RULES,
  replayCompetition,
} from '../../../sparkd-arcade/anti-cheat/competition-replay.mjs';

import {
  entryLamports,
  verifySolEntry,
} from '../../../sparkd-arcade/anti-cheat/entry-sol.mjs';

import competitionConfig from '../../../sparkd-arcade/backend/competition-config.json' with { type: 'json' };

const treasury = competitionConfig.treasury.address ?? '';
let treasuryReady = false;
try {
  treasuryReady =
    bs58.decode(treasury).length === 32 &&
    treasury !== '11111111111111111111111111111111';
} catch {}

const replayFlag = Deno.env.get('SPARKD_COMPETITION_REPLAY_ENABLED') === 'true';
const paidEntryFlag = Deno.env.get('SPARKD_PAID_ENTRY_ENABLED') === 'true';
const maxBodyBytes = 512 * 1024;
const validRunId = (value: unknown) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

async function readBody(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return body + decoder.decode();
    bytes += value.byteLength;
    if (bytes > maxBodyBytes) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(value, { stream: true });
  }
}

const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);
const hash = async (s: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)),
    ),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
Deno.serve(async (req) => {
  const origin = req.headers.get('origin') || '';
  const headers = {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'content-type,apikey,authorization',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  };
  const out = (x: unknown, status = 200) =>
    new Response(JSON.stringify(x), { status, headers });
  if (
    origin &&
    ![
      'https://agenteaves.github.io',
      'https://sparkdcoin.com',
      'https://www.sparkdcoin.com',
    ].includes(origin)
  )
    return out({ error: 'Origin denied' }, 403);
  if (req.method === 'OPTIONS') return out({});
  if (req.method !== 'POST') return out({ error: 'Method denied' }, 405);
  try {
    const raw = await readBody(req);
    if (raw === null) return out({ error: 'Too large' }, 413);
    const b = JSON.parse(raw),
      now = new Date().toISOString();
    if (raw.length > 8192 && b.action !== 'finish_competition')
      return out({ error: 'Too large' }, 413);
    let scheduledPaid = false;
    if (
      [
        'profile',
        'reserve',
        'verified_top5',
        'finish_competition',
        'entry_status',
        'entry_quote',
        'entry_bind',
        'entry_confirm',
      ].includes(b.action)
    ) {
      const { data, error } = await db.rpc('sparkd_runner_paid_launched');
      if (error)
        return out(
          { error: 'Competition schedule temporarily unavailable' },
          503,
        );
      scheduledPaid = data === true;
    }
    const competitionEnabled = replayFlag || scheduledPaid;
    const paidEntryRequired = paidEntryFlag || scheduledPaid;
    const paidEntryEnabled = competitionEnabled && paidEntryRequired;
    if (b.action === 'verified_top5') {
      if (!competitionEnabled)
        return out({ error: 'Verified rankings unavailable' }, 404);
      const { data, error } = await db.rpc(
        paidEntryEnabled
          ? 'sparkd_runner_paid_top5'
          : 'sparkd_elites_verified_top5',
      );
      if (error) throw error;
      return out({ entries: data });
    }
    if (b.action === 'challenge') {
      if (typeof b.wallet !== 'string' || bs58.decode(b.wallet).length !== 32)
        return out({ error: 'Invalid wallet' }, 400);
      const { count, error } = await db
        .from('sparkd_elites_challenges')
        .select('id', { count: 'exact', head: true })
        .eq('wallet', b.wallet)
        .gt('expires_at', now);
      if (error) throw error;
      if ((count || 0) >= 5)
        return out({ error: 'Try again in five minutes' }, 429);
      const id = crypto.randomUUID(),
        message =
          'SPARKD ELITES wallet login\nOrigin: ' +
          origin +
          '\nWallet: ' +
          b.wallet +
          '\nChallenge: ' +
          id;
      const { error: e } = await db.from('sparkd_elites_challenges').insert({
        id,
        wallet: b.wallet,
        message,
        expires_at: new Date(Date.now() + 300000).toISOString(),
      });
      if (e) throw e;
      return out({ id, message });
    }
    if (b.action === 'verify') {
      const { data: c, error } = await db
        .from('sparkd_elites_challenges')
        .select('*')
        .eq('id', b.id)
        .eq('used', false)
        .gt('expires_at', now)
        .maybeSingle();
      if (error || !c) return out({ error: 'Challenge expired' }, 401);
      if (
        !nacl.sign.detached.verify(
          new TextEncoder().encode(c.message),
          bs58.decode(b.signature),
          bs58.decode(c.wallet),
        )
      )
        return out({ error: 'Invalid signature' }, 401);
      const { data: used } = await db
        .from('sparkd_elites_challenges')
        .update({ used: true })
        .eq('id', c.id)
        .eq('used', false)
        .gt('expires_at', now)
        .select('id')
        .maybeSingle();
      if (!used) return out({ error: 'Challenge already used' }, 401);
      const token = crypto.randomUUID() + crypto.randomUUID();
      const { error: e } = await db.from('sparkd_elites_sessions').insert({
        token_hash: await hash(token),
        wallet: c.wallet,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      });
      if (e) throw e;
      return out({ token });
    }
    if (typeof b.token !== 'string' || b.token.length !== 72)
      return out({ error: 'Login required' }, 401);
    const token_hash = await hash(b.token);
    const { data: s } = await db
      .from('sparkd_elites_sessions')
      .select('wallet')
      .eq('token_hash', token_hash)
      .gt('expires_at', now)
      .maybeSingle();
    if (!s) return out({ error: 'Login expired' }, 401);
    if (b.action === 'logout') {
      await db
        .from('sparkd_elites_sessions')
        .delete()
        .eq('token_hash', token_hash);
      return out({ ok: true });
    }
    if (b.action === 'register') {
      if (
        typeof b.username !== 'string' ||
        !/^[a-zA-Z0-9 _-]{3,16}$/.test(b.username)
      )
        return out({ error: 'Invalid username' }, 400);
      const { error } = await db
        .from('sparkd_elites_profiles')
        .insert({ wallet: s.wallet, username: b.username });
      if (error)
        return out(
          { error: 'Profile already exists or registration failed' },
          409,
        );
      return out({ ok: true });
    }
    if (
      b.action === 'entry_status' &&
      paidEntryRequired &&
      !competitionEnabled
    ) {
      return out({ open: false, entered: false });
    }
    if (
      paidEntryEnabled &&
      ['entry_status', 'entry_quote', 'entry_bind', 'entry_confirm'].includes(
        b.action,
      )
    ) {
      if (b.action === 'entry_confirm' || b.action === 'entry_bind') {
        if (
          !validRunId(b.quote) ||
          typeof b.signature !== 'string' ||
          !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(b.signature)
        )
          return out({ error: 'Invalid entry receipt' }, 400);
        if (b.action === 'entry_bind') {
          const { data: bound, error } = await db.rpc(
            'sparkd_runner_bind_receipt',
            {
              p_wallet: s.wallet,
              p_quote: b.quote,
              p_signature: b.signature,
            },
          );
          if (error) throw error;
          if (!bound)
            return out(
              {
                error: 'This quote already has an entry transaction or expired',
              },
              409,
            );
          return out({ bound: true });
        }
        const { data: quote, error } = await db
          .from('sparkd_runner_entry_quotes')
          .select(
            'id,wallet,raw_amount,treasury,created_at,expires_at,signed_transaction',
          )
          .eq('id', b.quote)
          .eq('wallet', s.wallet)
          .maybeSingle();
        if (error) throw error;
        if (!quote || quote.signed_transaction !== b.signature)
          return out({ error: 'Entry quote unavailable' }, 404);
        const response = await fetch(
          Deno.env.get('SPARKD_SOLANA_RPC_URL') ??
            'https://solana-rpc.publicnode.com',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'getTransaction',
              params: [
                b.signature,
                {
                  encoding: 'jsonParsed',
                  commitment: 'finalized',
                  maxSupportedTransactionVersion: 0,
                },
              ],
            }),
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!response.ok)
          return out(
            { error: 'Solana verification unavailable. Retry confirmation.' },
            503,
          );
        const transaction = (await response.json()).result;
        if (!transaction)
          return out(
            { error: 'Waiting for Solana finalization. Retry confirmation.' },
            409,
          );
        if (!verifySolEntry(transaction, quote, b.signature))
          return out(
            { error: 'SOL payment does not match the entry quote' },
            422,
          );
        const { data: accepted, error: acceptError } = await db.rpc(
          'sparkd_runner_accept_entry',
          {
            p_wallet: s.wallet,
            p_quote: b.quote,
            p_signature: b.signature,
          },
        );
        if (acceptError) throw acceptError;
        if (!accepted)
          return out({ error: 'Entry has already been claimed' }, 409);
        return out({ entered: true });
      }
      const { data: week, error: weekError } = await db.rpc(
        'sparkd_runner_open_week',
      );
      if (weekError) throw weekError;
      if (!week)
        return b.action === 'entry_status'
          ? out({ open: false, entered: false })
          : out({ error: 'Competition is closed' }, 409);
      const { data: entry, error: entryError } = await db
        .from('sparkd_runner_entries')
        .select('week_start')
        .eq('wallet', s.wallet)
        .eq('week_start', week)
        .maybeSingle();
      if (entryError) throw entryError;
      if (b.action === 'entry_status')
        return out({ open: treasuryReady || !!entry, entered: !!entry });
      if (entry)
        return out({ error: 'This week’s entry is already active' }, 409);
      if (s.wallet === treasury)
        return out({ error: 'Use a different wallet to pay the Runner treasury.' }, 409);
      if (!treasuryReady)
        return out({ error: 'SOL entry is temporarily unavailable' }, 503);
      const response = await fetch(
        'https://api.coinbase.com/v2/prices/SOL-USD/spot',
        {
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok) return out({ error: 'SOL price unavailable' }, 503);
      const lamports = entryLamports((await response.json()).data?.amount);
      if (!lamports) return out({ error: 'SOL quote unavailable' }, 503);
      const { data: quote, error: quoteError } = await db.rpc(
        'sparkd_runner_issue_sol_quote',
        {
          p_wallet: s.wallet,
          p_raw: lamports,
          p_treasury: treasury,
        },
      );
      if (quoteError)
        return out({ error: 'Entry unavailable for this wallet or week' }, 409);
      return out({ quote });
    }
    if (b.action === 'reserve' && paidEntryRequired && !competitionEnabled) {
      return out({ error: 'Paid competition is temporarily unavailable' }, 503);
    }
    if (b.action === 'reserve' && competitionEnabled) {
      let seed = 0;
      while (seed === 0) seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const { data, error } = await db.rpc(
        paidEntryEnabled
          ? 'sparkd_runner_reserve_paid'
          : 'sparkd_elites_reserve_competition',
        {
          p_wallet: s.wallet,
          p_seed: seed,
          p_rules: COMPETITION_RULES,
        },
      );
      if (error) return out({ error: 'Attempt unavailable' }, 409);
      return out({ run: data });
    }
    if (b.action === 'finish_competition') {
      if (!competitionEnabled)
        return out({ error: 'Competition verification unavailable' }, 404);
      if (!validRunId(b.run) || b.replay?.runId !== b.run)
        return out({ error: 'Invalid run' }, 400);
      const { data: run, error } = await db
        .from('sparkd_elites_runs')
        .select('id,seed,competition_rules,started_at,finished_at')
        .eq('id', b.run)
        .eq('wallet', s.wallet)
        .maybeSingle();
      if (error) throw error;
      if (
        !run ||
        run.finished_at ||
        run.competition_rules !== COMPETITION_RULES
      )
        return out({ error: 'Run submission rejected' }, 409);
      const verified = replayCompetition(b.replay, {
        runId: run.id,
        seed: Number(run.seed),
        rulesVersion: run.competition_rules,
        issuedAt: Date.parse(run.started_at),
        consumed: false,
      });
      if (!verified.ok)
        return out({ error: 'Replay rejected', reason: verified.reason }, 422);
      const { data: finished, error: finishError } = await db.rpc(
        'sparkd_elites_finish_competition',
        {
          p_wallet: s.wallet,
          p_run: run.id,
          p_rules: run.competition_rules,
          p_seed: run.seed,
          p_score: verified.score,
        },
      );
      if (finishError) throw finishError;
      if (!finished) return out({ error: 'Run submission rejected' }, 409);
      return out({ ok: true, score: verified.score });
    }
    if (b.action === 'reserve') {
      const { data, error } = await db.rpc('sparkd_elites_reserve', {
        p_wallet: s.wallet,
      });
      if (error) return out({ error: 'Attempt unavailable' }, 409);
      return out({ run: data });
    }
    if (b.action === 'finish') {
      if (!Number.isSafeInteger(b.score) || b.score < 0 || b.score > 100000000)
        return out({ error: 'Invalid score' }, 400);
      const { data, error } = await db.rpc('sparkd_elites_finish_test', {
        p_wallet: s.wallet,
        p_run: b.run,
        p_score: b.score,
      });
      if (error) return out({ error: 'Run submission rejected' }, 409);
      return out({ ok: true });
    }
    if (b.action === 'profile') {
      const { data, error } = await db
        .from('sparkd_elites_profiles')
        .select('username')
        .eq('wallet', s.wallet)
        .maybeSingle();
      if (error) throw error;
      const { data: stats, error: e } = await db.rpc(
        'sparkd_elites_player_stats',
        { p_wallet: s.wallet },
      );
      if (e) throw e;
      return out({
        profile: data,
        stats,
        competitionEnabled,
        paidEntryEnabled: paidEntryRequired,
      });
    }
    return out({ error: 'Unknown action' }, 400);
  } catch {
    return out({ error: 'Request failed' }, 400);
  }
});
