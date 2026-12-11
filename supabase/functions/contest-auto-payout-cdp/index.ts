import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

import {
  TREASURY_ADDRESS, bal, b58, b64d, blockHeight, latestBlockhash, price, send, state, tx,
} from "../_shared/cdp-solana-payout.ts";

const FEE_RESERVE = 5_000_000;
const PLACEHOLDER_BLOCKHASH = "SysvarRecentB1ockHashes11111111111111111";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
});

function expectedUsd(type: string) {
  return type === "first_place" ? 12 : type === "second_place" ? 10 : type === "third_place" ? 8 : type === "fourth_place" ? 6 : type === "fifth_place" ? 4 : 0;
}
function hasPlaceholderBlockhash(prepared: string | null) {
  if (!prepared) return false;
  try {
    const raw = b64d(prepared);
    const marker = b58(PLACEHOLDER_BLOCKHASH);
    outer: for (let i = 0; i <= raw.length - marker.length; i++) {
      for (let j = 0; j < marker.length; j++) if (raw[i + j] !== marker[j]) continue outer;
      return true;
    }
  } catch (_) {}
  return false;
}

Deno.serve(async req => {
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL");
  const sr = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const id = Deno.env.get("CDP_API_KEY_ID");
  const sec = Deno.env.get("CDP_API_KEY_SECRET");
  const ws = Deno.env.get("CDP_WALLET_SECRET");
  if (!url || !sr || !id || !sec || !ws) return json({ success: false, error: "Server configuration unavailable" }, 500);

  const db = createClient(url, sr, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: ok } = await db.rpc("verify_meme_week_payout_cron", { p_token: req.headers.get("x-sparkd-cron-key") || "" });
  if (ok !== true) return json({ success: false, error: "Unauthorized" }, 401);

  let job: any = null;
  let sent = false;
  try {
    await db.rpc("sync_meme_week_payout_jobs");
    await db.rpc("requeue_stale_meme_week_payout_jobs");

    const { data: old } = await db.from("meme_week_payout_jobs")
      .select("id,transaction_signature")
      .eq("status", "broadcasting")
      .not("transaction_signature", "is", null)
      .order("broadcast_prepared_at")
      .limit(1)
      .maybeSingle();

    if (old?.transaction_signature) {
      const st = await state(old.transaction_signature);
      if (st === "confirmed") {
        const { error } = await db.rpc("complete_meme_week_payout", { p_job_id: old.id, p_signature: old.transaction_signature });
        if (error) throw error;
        return json({ success: true, action: "confirmed_existing", jobId: old.id, signature: old.transaction_signature });
      }
      if (st === "failed") {
        await db.rpc("reset_failed_meme_week_cdp_payout", { p_job_id: old.id, p_error: "confirmed_failed" });
        return json({ success: true, action: "reset_failed_existing", jobId: old.id });
      }
      return json({ success: true, action: "awaiting_confirmation", jobId: old.id, signature: old.transaction_signature });
    }

    const { data: j, error: claimError } = await db.rpc("claim_next_meme_week_payout_job");
    if (claimError) throw claimError;
    if (!j) return json({ success: true, action: "idle", treasuryAddress: TREASURY_ADDRESS, balanceLamports: await bal() });
    job = j;

    b58(j.recipient_wallet);
    const allowedTypes = ["first_place", "second_place", "third_place", "fourth_place", "fifth_place"];
    if (!allowedTypes.includes(j.payout_type)) throw new Error("invalid_payout_type");
    const expected = expectedUsd(j.payout_type);
    if (!expected || Number(j.reward_usd) !== expected) throw new Error("usd_reward_guard_failed");

    let lamports = Number(j.amount_lamports || 0);
    let amountSol = Number(j.amount_sol || 0);
    let solPrice = j.sol_price_usd == null ? null : Number(j.sol_price_usd);
    let prepared = j.prepared_transaction as string | null;
    let idem = j.idempotency_key as string | null;
    let recentBlockhash = j.recent_blockhash as string | null;
    let lastValidBlockHeight = Number(j.last_valid_block_height || 0);

    if (!lamports) {
      solPrice = await price();
      lamports = Math.max(1, Math.round(expected / solPrice * 1e9));
      amountSol = lamports / 1e9;
    }

    let mustRefresh = !prepared || !idem || hasPlaceholderBlockhash(prepared);
    if (!mustRefresh && lastValidBlockHeight > 0) {
      const currentHeight = await blockHeight();
      if (currentHeight > lastValidBlockHeight) mustRefresh = true;
    }

    if (mustRefresh) {
      const latest = await latestBlockhash();
      recentBlockhash = latest.blockhash;
      lastValidBlockHeight = latest.lastValidBlockHeight;
      prepared = tx(j.recipient_wallet, lamports, recentBlockhash);
      idem = crypto.randomUUID();

      if (!j.prepared_transaction || !j.idempotency_key || !j.amount_lamports) {
        const { data: p, error } = await db.rpc("prepare_meme_week_cdp_payout", {
          p_job_id: j.id,
          p_idempotency_key: idem,
          p_prepared_transaction: prepared,
          p_amount_lamports: lamports,
          p_amount_sol: amountSol,
          p_sol_price_usd: solPrice,
        });
        if (error) throw error;
        lamports = Number(p.amount_lamports);
        amountSol = Number(p.amount_sol);
        solPrice = Number(p.sol_price_usd);
        prepared = p.prepared_transaction;
        idem = p.idempotency_key;
      }

      const { error: refreshError } = await db.from("meme_week_payout_jobs").update({
        prepared_transaction: prepared,
        idempotency_key: idem,
        recent_blockhash: recentBlockhash,
        last_valid_block_height: lastValidBlockHeight,
        amount_lamports: lamports,
        amount_sol: amountSol,
        sol_price_usd: solPrice,
        updated_at: new Date().toISOString(),
      }).eq("id", j.id).eq("status", "processing");
      if (refreshError) throw refreshError;
    }

    if (Number(j.reward_usd) !== expected) throw new Error("payout_amount_guard_failed");
    if (await bal() < lamports + FEE_RESERVE) throw new Error("treasury_balance_too_low");

    const sig = await send(id, sec, ws, prepared!, idem!);
    const { error: recordError } = await db.rpc("record_meme_week_cdp_broadcast", { p_job_id: j.id, p_signature: sig });
    if (recordError) throw recordError;
    sent = true;

    for (let i = 0; i < 10; i++) {
      const st = await state(sig);
      if (st === "confirmed") {
        const { error } = await db.rpc("complete_meme_week_payout", { p_job_id: j.id, p_signature: sig });
        if (error) throw error;
        return json({ success: true, action: "paid", jobId: j.id, payoutType: j.payout_type, amountSol, solPriceUsd: solPrice, signature: sig });
      }
      if (st === "failed") {
        await db.rpc("reset_failed_meme_week_cdp_payout", { p_job_id: j.id, p_error: "confirmed_failed" });
        return json({ success: false, action: "confirmed_failed_requeued", jobId: j.id, signature: sig }, 502);
      }
      await new Promise(r => setTimeout(r, 2000));
    }
    return json({ success: true, action: "broadcast_pending_confirmation", jobId: j.id, signature: sig });
  } catch (e) {
    console.error(e);
    if (job?.id && !sent) await db.rpc("release_meme_week_payout_job", { p_job_id: job.id, p_error: e instanceof Error ? e.message : "worker_error" });
    return json({ success: false, action: sent ? "broadcast_recorded_error" : "retryable_error", jobId: job?.id || null, error: e instanceof Error ? e.message : "Unknown error" }, 500);
  }
});
