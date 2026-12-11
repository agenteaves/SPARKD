# SPARKD Arcade secure backend — implementation contract (draft)

**Status: design only; not deployed or connected to the website.** The `schema-draft.sql` file has NOT been executed against Supabase.

## Backend endpoints (future)

### POST /arcade/runs/start
- Require a valid authenticated user JWT; resolve identity server-side.
- Allocate one of five daily slots transactionally, keyed by user and UTC day. Reject once all five are used. Never accept a client-selected seed or player ID.
- Generate a cryptographically random nonzero 32-bit seed and one-use UUID.
- Persist server start and expiry timestamps; return run ID, seed, rules version, and expiry.
- Set strict rate limits and reject concurrent requests that exceed quota.

### POST /arcade/runs/:id/finalize
- Authenticate same player; accept bounded input events only (not authoritative score).
- Reject expired, already-finalized, and other players' runs.
- Replay using a server-controlled seed and shared versioned deterministic physics.
- Check wall-clock duration with tolerance, event counts/rates, and valid terminal state.
- Atomically transition the run from active to verified/rejected; never allow second submission.
- Return verified score only after replay succeeds.

### GET /arcade/leaderboard?period=weekly
- Read only `state='verified'` rows; calculate UTC weekly range on the server.
- Return nickname and verified score; do not expose emails, user UUIDs, or raw event logs.

## Release gates
1. Run the current replay regression tests in CI and add browser-to-validator parity tests.
2. Resolve pause/resume, lag, input timing, and finish-state behavior in a shared simulation core.
3. Review existing Supabase project configuration before executing SQL.
4. Implement authenticated backend functions; never expose service-role credentials to browsers.
5. Run adversarial tests: fake JWT, replayed run ID, tampered seed, forged score, duplicated events, concurrent start, clock changes, and oversized payload.
6. Enable official rankings only after security review; **no token prizes** until further approval.

## SQL review notes
- Schema is private and client grants are revoked. There are no client RLS policies.
- `run_number` supports up to five starts per UTC day. A transaction must select a free slot safely; the uniqueness constraint is the last line of defense.
- Server-side completion requires an atomic state transition.
- No changes to existing production tables or application routing are required for this draft.

## Paid runner competition

The arcade can request a time-limited $3 SPARKD quote, build a Token-2022
BurnChecked transaction for a supported signing wallet, and bind its signature
before broadcasting. The wallet must approve the burn. After finalization, the
authenticated service checks the mint, amount, wallet, quote memo and execution
time. The database admits one receipt per wallet and competition week. A paid
entry shares the existing three-attempt quota, so the rollout must begin in a
fresh competition week.

Apply the verification SQL before the paid-entry SQL in a test database.
Select a Monday in `sparkd_runner_weeks` to open a runner competition. Paid
entry requires both the replay and paid-entry service flags. Test wallet signing
with the intended Solana RPC before enabling either production entry point.
External mobile wallet redirects currently support sign-in. The paid entry
button requires a wallet browser or desktop provider exposing `signTransaction`.

The runner payout worker uses the same Coinbase CDP treasury as Meme of the
Week. The SQL freezes the paid podium once the last replay window ends. The
worker leases one job at a time and saves the exact transaction and provider
idempotency key before broadcasting. A finalized failure can retry. An expired
transaction with uncertain broadcast status goes to review.

Deploy the runner payout worker with its flag disabled and exercise the full
entry, replay, ranking and payout sequence with a test treasury before opening
a production week. Schedule the worker with the existing authenticated cron
mechanism. Select runner weeks that are reserved for the runner competition.
The source configuration keeps production entry and payouts disabled.

The first approved paid week begins Monday, December 14, 2026 at 12:00 a.m.
Central Time. Entry and new attempts close Saturday, December 19 at 6:00 p.m.
Central Time. The database schedule activates the paid and verified paths at
opening. While no selected week is open after launch, new reservations are
blocked. Apply [the schedule seed](first-paid-week.sql) only after deploying
the matching database, Edge Function, and browser updates.
