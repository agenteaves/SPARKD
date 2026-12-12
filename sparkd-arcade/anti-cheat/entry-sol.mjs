export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const LAMPORTS_PER_SOL = 1_000_000_000;
export const entryMemo = (id) => 'SPARKD SOL runner entry:' + id;

export function entryLamports(priceUsd) {
  if (typeof priceUsd !== 'string' || !/^\d+(?:\.\d{1,8})?$/.test(priceUsd))
    return null;
  const [whole, fraction = ''] = priceUsd.split('.');
  const price = BigInt(whole + fraction.padEnd(8, '0'));
  if (price === 0n) return null;
  const target = 3n * BigInt(LAMPORTS_PER_SOL) * 100_000_000n;
  const amount = (target + price - 1n) / price;
  return amount <= 1_000_000_000_000_000n ? amount.toString() : null;
}

export function verifySolEntry(tx, quote, signature) {
  if (
    !quote?.treasury ||
    quote.treasury === quote.wallet ||
    !tx?.meta ||
    tx.meta.err !== null ||
    !Number.isSafeInteger(tx.blockTime) ||
    tx.transaction?.signatures?.[0] !== signature
  )
    return false;
  const time = tx.blockTime * 1000;
  const validFrom = Date.parse(quote.created_at);
  const expires = Date.parse(quote.expires_at);
  if (!(time >= Math.floor(validFrom / 1000) * 1000 && time <= expires))
    return false;

  const message = tx.transaction.message;
  if (
    !message?.accountKeys?.some(
      (key) => key.pubkey === quote.wallet && key.signer === true,
    )
  )
    return false;
  const instructions = message.instructions;
  if (!Array.isArray(instructions)) return false;
  const transfers = instructions.filter(
    (ix) => ix.programId === SYSTEM_PROGRAM && ix.parsed?.type === 'transfer',
  );
  if (transfers.length !== 1) return false;
  const info = transfers[0].parsed.info;
  return (
    info?.source === quote.wallet &&
    info.destination === quote.treasury &&
    Number.isSafeInteger(info.lamports) &&
    String(info.lamports) === String(quote.raw_amount) &&
    instructions.some(
      (ix) =>
        ix.programId === MEMO_PROGRAM && ix.parsed === entryMemo(quote.id),
    )
  );
}
