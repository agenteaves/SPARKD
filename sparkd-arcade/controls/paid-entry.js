import {
  MEMO_PROGRAM,
  LAMPORTS_PER_SOL,
  entryMemo,
} from '../anti-cheat/entry-sol.mjs';

const RPC_URL = 'https://solana-rpc.publicnode.com';
const storageKey = (wallet) => 'sparkd-runner-sol-entry-v1:' + wallet;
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
    update('Getting a quote for $3 worth of SOL…');
    const { quote } = await call('entry_quote');
    const {
      Connection,
      PublicKey,
      SystemProgram,
      Transaction,
      TransactionInstruction,
    } = await import(
      'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm'
    );
    const rpc = new Connection(RPC_URL, 'confirmed');
    const owner = new PublicKey(wallet);
    const recipient = new PublicKey(quote.treasury);
    const lamports = Number(quote.lamports);
    if (
      !Number.isSafeInteger(lamports) ||
      lamports <= 0 ||
      recipient.equals(owner)
    ) {
      throw Error('Invalid SOL entry quote.');
    }
    const blockhash = await rpc.getLatestBlockhash();
    const exactSol = (lamports / LAMPORTS_PER_SOL)
      .toFixed(9)
      .replace(/0+$/, '')
      .replace(/\.$/, '');
    if (!isCurrent() || Date.now() >= Date.parse(quote.expiresAt))
      throw Error('Request a fresh quote.');
    const transaction = new Transaction({ ...blockhash, feePayer: owner }).add(
      SystemProgram.transfer({
        fromPubkey: owner,
        toPubkey: recipient,
        lamports,
      }),
      new TransactionInstruction({
        programId: new PublicKey(MEMO_PROGRAM),
        keys: [],
        data: new TextEncoder().encode(entryMemo(quote.id)),
      }),
    );
    update('Checking SOL balance and network fee…');
    const [balance, fee] = await Promise.all([
      rpc.getBalance(owner, 'confirmed'),
      rpc.getFeeForMessage(transaction.compileMessage(), 'confirmed'),
    ]);
    if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(fee.value) || fee.value < 0)
      throw Error('Unable to calculate the SOL network fee. Request a fresh quote.');
    const required = lamports + fee.value;
    const format = n => (n / LAMPORTS_PER_SOL).toFixed(9);
    if (balance < required)
      throw Error('Insufficient SOL. Required: ' + format(required) + ' SOL (entry ' + exactSol + ' + fee ' + format(fee.value) + '). Available: ' + format(balance) + ' SOL. Add SOL and try again.');
    if (!isCurrent() || Date.now() >= Date.parse(quote.expiresAt))
      throw Error('Request a fresh quote.');
    if (!window.confirm('Pay ' + exactSol + ' SOL (about $3) plus ' + format(fee.value) + ' SOL network fee? Total: ' + format(required) + ' SOL. This unlocks three attempts.'))
      return false;
    sessionStorage.setItem('sparkd-payment-quote:'+wallet,JSON.stringify({quote:quote.id,expiresAt:quote.expiresAt,lastValidBlockHeight:blockhash.lastValidBlockHeight}));
    const signed = await provider.signTransaction(transaction);
    sessionStorage.removeItem('sparkd-payment-quote:'+wallet);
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
  update('Waiting for Solana to confirm your payment…');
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

export async function recoverMobilePayment(wallet,raw,message,encode){
  const key='sparkd-payment-quote:'+wallet;
  const quote=JSON.parse(sessionStorage.getItem(key)||'null');
  if(!quote||Date.now()>=Date.parse(quote.expiresAt))throw Error('Payment quote expired. Request a fresh quote.');
  const {Transaction}=await import('https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm');
  const signed=Transaction.from(raw);
  if(encode(signed.serializeMessage())!==message||signed.feePayer?.toBase58()!==wallet||!signed.signature||!signed.verifySignatures())throw Error('Invalid signed payment.');
  const receipt={...quote,signature:encode(signed.signature),transaction:Array.from(signed.serialize())};
  localStorage.setItem(storageKey(wallet),JSON.stringify(receipt));
  sessionStorage.removeItem(key);
}
