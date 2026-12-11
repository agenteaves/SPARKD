export const SPARKD_MINT = 'BMU2rhUtANRS1hYKC1pQgxjcJ2Pn9PQURcf8CcRVpump';
export const SPARKD_DECIMALS = 6;
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export function verifyEntryBurn(tx, quote, signature) {
  if (
    !tx?.meta ||
    tx.meta.err !== null ||
    !Number.isSafeInteger(tx.blockTime) ||
    tx.transaction?.signatures?.[0] !== signature
  )
    return false;
  const time = tx.blockTime * 1000;
  if (
    time < Math.floor(Date.parse(quote.created_at) / 1000) * 1000 ||
    time > Date.parse(quote.expires_at)
  )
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
  const burns = instructions.filter(
    (ix) =>
      ix.programId === TOKEN_2022 &&
      ['burn', 'burnChecked'].includes(ix.parsed?.type),
  );
  if (burns.length !== 1 || burns[0].parsed.type !== 'burnChecked')
    return false;
  const info = burns[0].parsed.info;
  return (
    info?.mint === SPARKD_MINT &&
    info.authority === quote.wallet &&
    info.tokenAmount?.decimals === SPARKD_DECIMALS &&
    info.tokenAmount.amount === String(quote.raw_amount) &&
    instructions.some(
      (ix) =>
        ix.programId === MEMO_PROGRAM &&
        ix.parsed === 'SPARKD runner entry:' + quote.id,
    )
  );
}
