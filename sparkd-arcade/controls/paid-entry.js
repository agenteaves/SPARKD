import {
  SPARKD_MINT,
  SPARKD_DECIMALS,
  TOKEN_2022,
  MEMO_PROGRAM,
} from '../anti-cheat/entry-burn.mjs';

const RPC_URL = 'https://api.mainnet-beta.solana.com';
const storageKey = (wallet) => 'sparkd-runner-entry-v1:' + wallet;
const readReceipt = (wallet) =>
  JSON.parse(localStorage.getItem(storageKey(wallet)) || 'null');

export function hasPendingEntry(wallet) {
  try {
    return !!wallet && !!readReceipt(wallet);
  } catch {
    return false;
  }
}

export async function enterCompetition({
  wallet,
  provider,
  call,
  encodeSignature,
  isCurrent,
  update,
}) {
  const key = storageKey(wallet);
  let receipt = readReceipt(wallet);
  if (!receipt) {
    if (typeof provider?.signTransaction !== 'function') {
      throw Error(
        'Open the arcade in a wallet browser that supports transaction signing.',
      );
    }
    update('Getting a $3 SPARKD quote…');
    const { quote } = await call('entry_quote');
    const { Connection, PublicKey, Transaction, TransactionInstruction } =
      await import('https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm');
    const rpc = new Connection(RPC_URL, 'confirmed');
    const owner = new PublicKey(wallet);
    const mint = new PublicKey(SPARKD_MINT);
    const amount = BigInt(quote.rawAmount);
    const { value: accounts } = await rpc.getParsedTokenAccountsByOwner(owner, {
      mint,
    });
    const account = accounts.find(
      ({ account }) =>
        account.owner.toBase58() === TOKEN_2022 &&
        BigInt(account.data.parsed.info.tokenAmount.amount) >= amount,
    );
    if (!account)
      throw Error(
        'A SPARKD token account must have enough tokens for this entry.',
      );
    const blockhash = await rpc.getLatestBlockhash();
    const exactTokens = (Number(amount) / 10 ** SPARKD_DECIMALS).toLocaleString(
      undefined,
      {
        maximumFractionDigits: SPARKD_DECIMALS,
      },
    );
    if (!isCurrent() || Date.now() >= Date.parse(quote.expiresAt))
      throw Error('Request a fresh quote.');
    if (
      !window.confirm(
        'Burn ' +
          exactTokens +
          ' SPARKD (about $3) to unlock three attempts? This burn is permanent. Solana fees also apply.',
      )
    )
      return false;

    const data = new Uint8Array(10);
    data[0] = 15; // Token-2022 BurnChecked
    new DataView(data.buffer).setBigUint64(1, amount, true);
    data[9] = SPARKD_DECIMALS;
    const transaction = new Transaction({ ...blockhash, feePayer: owner }).add(
      new TransactionInstruction({
        programId: new PublicKey(TOKEN_2022),
        keys: [
          { pubkey: account.pubkey, isSigner: false, isWritable: true },
          { pubkey: mint, isSigner: false, isWritable: true },
          { pubkey: owner, isSigner: true, isWritable: false },
        ],
        data,
      }),
      new TransactionInstruction({
        programId: new PublicKey(MEMO_PROGRAM),
        keys: [],
        data: new TextEncoder().encode('SPARKD runner entry:' + quote.id),
      }),
    );
    const signed = await provider.signTransaction(transaction);
    if (!isCurrent() || Date.now() >= Date.parse(quote.expiresAt))
      throw Error('Quote expired before broadcast.');
    if (!signed.signature) throw Error('Wallet did not sign the transaction.');
    const raw = signed.serialize();
    receipt = {
      quote: quote.id,
      signature: encodeSignature(signed.signature),
      transaction: Array.from(raw),
      expiresAt: quote.expiresAt,
      lastValidBlockHeight: blockhash.lastValidBlockHeight,
    };
    localStorage.setItem(key, JSON.stringify(receipt));
  }

  // A retry uses the original signed bytes and therefore the same transaction signature.
  update('Confirming the entry with Solana…');
  if (
    receipt.transaction &&
    Date.now() < Date.parse(receipt.expiresAt) &&
    isCurrent()
  ) {
    await call('entry_bind', {
      quote: receipt.quote,
      signature: receipt.signature,
    });
    if (!isCurrent() || Date.now() >= Date.parse(receipt.expiresAt))
      return false;
    const { Connection } = await import(
      'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm'
    );
    const rpc = new Connection(RPC_URL, 'confirmed');
    try {
      await rpc.sendRawTransaction(Uint8Array.from(receipt.transaction), {
        maxRetries: 0,
      });
    } catch {
      /* The RPC may already have accepted this signature. Check it with the verifier. */
    }
  }
  if (!isCurrent()) return false;
  try {
    await call('entry_confirm', {
      quote: receipt.quote,
      signature: receipt.signature,
    });
    localStorage.removeItem(key);
    return true;
  } catch (error) {
    if (Date.now() >= Date.parse(receipt.expiresAt)) {
      const { Connection } = await import(
        'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm'
      );
      const rpc = new Connection(RPC_URL, 'finalized');
      const [height, status] = await Promise.all([
        rpc.getBlockHeight('finalized'),
        rpc.getSignatureStatuses([receipt.signature], {
          searchTransactionHistory: true,
        }),
      ]);
      const chainStatus = status.value[0];
      if (
        chainStatus?.err ||
        (!chainStatus && height > receipt.lastValidBlockHeight)
      ) {
        localStorage.removeItem(key);
        throw Error(
          'The transaction did not complete. You can request a new quote.',
        );
      }
    }
    throw error;
  }
}
