import { SPARKD_MINT, SPARKD_DECIMALS, TOKEN_2022 } from '../anti-cheat/entry-burn.mjs';
import { SYSTEM_PROGRAM } from '../anti-cheat/entry-sol.mjs';

const RPC_URL = 'https://solana-rpc.publicnode.com';
const EXPLORER = 'https://solscan.io';
const FINALIZED = { commitment: 'finalized' };
const LIMIT = 15;
const refresh = document.getElementById('refreshTreasury');
const treasuryStatus = document.getElementById('treasuryStatus');
const activityStatus = document.getElementById('activityStatus');
const list = document.getElementById('treasuryActivity');
const details = new Map();
let wallet;
let busy = false;

async function rpc(method, params) {
  const response = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error('Solana RPC unavailable');
  const body = await response.json();
  if (body.error || !Object.hasOwn(body, 'result')) throw Error('Solana RPC unavailable');
  return body.result;
}

async function loadSparkd() {
  try {
    const { value: accounts } = await rpc('getTokenAccountsByOwner', [
      wallet, { mint: SPARKD_MINT }, { ...FINALIZED, encoding: 'jsonParsed' },
    ]);
    const total = accounts.reduce((sum, record) => sum + BigInt(record.account.data.parsed.info.tokenAmount.amount), 0n);
    return { accounts, balance: amount(total, SPARKD_DECIMALS), approximate: false };
  } catch {
    const response = await fetch('https://uxpbgzksfizkyxubctep.supabase.co/functions/v1/sparkd-balance', {
      method: 'POST',
      headers: { apikey: 'sb_publishable_wf4FFwp5uV0ppQ140WE6NA_TzNQzl2J', 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: wallet, includeAccounts: true }),
      signal: AbortSignal.timeout(18000),
    });
    if (!response.ok) throw Error('Balance service unavailable');
    const { balance, tokenAccounts } = await response.json();
    if (typeof balance !== 'string' || !/^\d+\.\d{2}$/.test(balance)) throw Error('Invalid SPARKD balance');
    const hundredths = BigInt(balance.replace('.', ''));
    const accounts = Array.isArray(tokenAccounts) ? tokenAccounts.map(pubkey => ({ pubkey })) : [];
    return { accounts, balance: amount(hundredths, 2), approximate: true, partialHistory: !Array.isArray(tokenAccounts) };
  }
}

function amount(atoms, decimals) {
  const scale = 10n ** BigInt(decimals);
  const value = atoms < 0n ? -atoms : atoms;
  const whole = (value / scale).toLocaleString();
  const fraction = (value % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return (atoms < 0n ? '−' : '') + whole + (fraction ? '.' + fraction : '');
}

function tokenTotal(balances) {
  return (balances ?? []).filter(token => token.owner === wallet && token.mint === SPARKD_MINT)
    .reduce((sum, token) => sum + BigInt(token.uiTokenAmount.amount), 0n);
}

function describe(tx, item) {
  if (item.err || tx?.meta?.err) return { label: 'Failed transaction' };
  if (!tx?.meta) return { label: 'Transaction' };
  const { meta } = tx;
  const message = tx.transaction.message;
  const index = message.accountKeys.findIndex(key => key.pubkey === wallet);
  const sol = index < 0 ? 0n : BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]);
  const sparkd = tokenTotal(meta.postTokenBalances) - tokenTotal(meta.preTokenBalances);
  const instructions = [...message.instructions, ...(meta.innerInstructions ?? []).flatMap(group => group.instructions)];
  const ownedTokenAccounts = new Set(
    [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])]
      .filter(token => token.owner === wallet && token.mint === SPARKD_MINT)
      .map(token => message.accountKeys[token.accountIndex]?.pubkey)
  );
  const burn = instructions.some(ix => {
    const info = ix.parsed?.info;
    return ix.programId === TOKEN_2022 && ['burn', 'burnChecked'].includes(ix.parsed?.type) &&
      info?.mint === SPARKD_MINT && (info.authority === wallet || ownedTokenAccounts.has(info.account));
  });
  const incoming = instructions.some(ix => ix.programId === SYSTEM_PROGRAM &&
    ix.parsed?.type === 'transfer' && ix.parsed.info?.destination === wallet);
  const outgoing = instructions.some(ix => ix.programId === SYSTEM_PROGRAM &&
    ix.parsed?.type === 'transfer' && ix.parsed.info?.source === wallet);
  const labels = [];
  if (incoming) labels.push('SOL received');
  if (outgoing) labels.push('SOL sent');
  if (burn) labels.push('SPARKD burn');
  if (sparkd && !burn) labels.push(sparkd > 0n ? 'SPARKD received' : 'SPARKD sent');
  return { label: labels.join(' · ') || 'Wallet activity', sol, sparkd };
}

async function loadActivity(accounts) {
  const addresses = [wallet, ...accounts.map(account => account.pubkey)];
  const histories = await Promise.all(addresses.map(address =>
    rpc('getSignaturesForAddress', [address, { ...FINALIZED, limit: LIMIT }])
  ));
  const recent = [...new Map(histories.flat().map(item => [item.signature, item])).values()]
    .sort((a, b) => b.slot - a.slot).slice(0, LIMIT);

  // Limit concurrent detail lookups to avoid rate limiting on first load.
  for (let offset = 0; offset < recent.length; offset += 4) {
    await Promise.all(recent.slice(offset, offset + 4).map(async item => {
      if (details.has(item.signature)) return;
      try {
        const data = await rpc('getTransaction', [item.signature, {
          ...FINALIZED, encoding: 'jsonParsed', maxSupportedTransactionVersion: 0,
        }]);
        if (data) details.set(item.signature, describe(data, item));
      } catch { /* Keep the transaction explorer link if details are unavailable. */ }
    }));
  }
  const active = new Set(recent.map(item => item.signature));
  for (const signature of details.keys()) if (!active.has(signature)) details.delete(signature);

  list.replaceChildren(...recent.map(item => {
    const { label, sol, sparkd } = details.get(item.signature) ?? describe(null, item);
    const row = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = label;
    const summary = document.createElement('span');
    const changes = [];
    if (sol) changes.push((sol > 0n ? '+' : '') + amount(sol, 9) + ' SOL');
    if (sparkd) changes.push((sparkd > 0n ? '+' : '') + amount(sparkd, SPARKD_DECIMALS) + ' SPARKD');
    if (item.blockTime) changes.push(new Date(item.blockTime * 1000).toLocaleString());
    summary.textContent = changes.join(' · ');
    const link = document.createElement('a');
    link.href = EXPLORER + '/tx/' + encodeURIComponent(item.signature);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'View transaction ' + item.signature.slice(0, 8) + '…';
    row.append(title, summary, link);
    return row;
  }));
  activityStatus.textContent = recent.length ? '' : 'No finalized transactions found.';
}

async function update() {
  if (busy || !wallet) return;
  busy = true;
  refresh.disabled = true;
  try {
    const [sol, tokens] = await Promise.allSettled([
      rpc('getBalance', [wallet, FINALIZED]),
      loadSparkd(),
    ]);
    if (sol.status === 'fulfilled') {
      document.getElementById('solBalance').textContent = amount(BigInt(sol.value.value), 9) + ' SOL';
    }
    const tokenData = tokens.status === 'fulfilled' ? tokens.value : null;
    if (tokenData) document.getElementById('sparkdBalance').textContent =
      (tokenData.approximate ? '≈ ' : '') + tokenData.balance + ' SPARKD';
    treasuryStatus.textContent = sol.status === 'fulfilled' && tokens.status === 'fulfilled'
      ? 'Updated ' + new Date().toLocaleTimeString() + ' · Refreshes every 30 seconds'
      : 'Some balances are temporarily unavailable. Showing last known values where available.';
    await loadActivity(tokenData?.accounts ?? []);
    if (!tokenData || tokenData.partialHistory) {
      activityStatus.textContent = 'Showing wallet transactions. Token-account history is temporarily unavailable.';
    }
  } catch {
    activityStatus.textContent = 'Activity temporarily unavailable. Use the explorer for the latest history.';
  } finally {
    refresh.disabled = false;
    busy = false;
  }
}

try {
  const config = await fetch('./backend/competition-config.json', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!config.ok) throw Error('Treasury configuration unavailable');
  wallet = (await config.json()).treasury?.address;
  if (typeof wallet !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw Error('Treasury unavailable');
  const address = document.getElementById('treasuryAddress');
  address.textContent = wallet;
  address.href = document.getElementById('fullHistory').href = EXPLORER + '/account/' + wallet;
  refresh.addEventListener('click', update);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void update(); });
  setInterval(() => { if (!document.hidden) void update(); }, 30000);
  void update();
} catch {
  treasuryStatus.textContent = 'The treasury address is temporarily unavailable.';
  activityStatus.textContent = '';
  refresh.disabled = true;
}
