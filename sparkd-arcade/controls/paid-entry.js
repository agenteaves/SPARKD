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
    sessionStorage.setItem('sparkd-payment-quote:'+wallet,JSON.stringify({quote:quote.id,expiresAt:quote.expiresAt,lastValidBlockHeight:blockhash.lastValidBlockHeight,blockhash:blockhash.blockhash,treasury:quote.treasury,lamports}));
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
  const {Transaction,SystemInstruction,SystemProgram}=await import('https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm');
  const signed=Transaction.from(raw);
  if(signed.feePayer?.toBase58()!==wallet)throw Error('Payment rejected: wallet fee payer changed (PAY-01).');
  if(!signed.signature||!signed.verifySignatures())throw Error('Payment rejected: wallet signature is missing or invalid (PAY-02).');
  // Wallets can recompile account ordering. Validate the actual authorized
  // instructions instead of requiring byte-identical message serialization.
  if(encode(signed.serializeMessage())!==message){
    if(!quote.treasury||!Number.isSafeInteger(quote.lamports)||signed.recentBlockhash!==quote.blockhash||signed.signatures.length!==1)throw Error('Payment rejected: transaction details changed (PAY-03). Request a fresh quote.');
    let transfers=0,memos=0,limits=0,prices=0,guards=0,units=200000,microPrice=0n;
    for(const ix of signed.instructions){
      const program=ix.programId.toBase58();
      if(program===SystemProgram.programId.toBase58()){
        let t;try{t=SystemInstruction.decodeTransfer(ix);}catch{throw Error('Payment rejected: unexpected transfer instruction (PAY-04).');}
        if(ix.keys.length!==2||t.fromPubkey.toBase58()!==wallet||t.toPubkey.toBase58()!==quote.treasury||String(t.lamports)!==String(quote.lamports))throw Error('Payment rejected: transfer amount or recipient changed (PAY-04).');
        transfers++;
      }else if(program===MEMO_PROGRAM){
        if(ix.keys.length||new TextDecoder().decode(ix.data)!==entryMemo(quote.quote))throw Error('Payment rejected: entry reference changed (PAY-05).');
        memos++;
      }else if(program==='ComputeBudget111111111111111111111111111111'&&ix.keys.length===0&&ix.data.length===5&&ix.data[0]===2){
        limits++;
        units=new DataView(ix.data.buffer,ix.data.byteOffset,ix.data.byteLength).getUint32(1,true);
      }else if(program==='ComputeBudget111111111111111111111111111111'&&ix.keys.length===0&&ix.data.length===9&&ix.data[0]===3){
        prices++;
        microPrice=new DataView(ix.data.buffer,ix.data.byteOffset,ix.data.byteLength).getBigUint64(1,true);
      }else if(program==='L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'&&ix.data[0]===6&&ix.data.length===16&&ix.keys.length>0&&ix.keys.every(k=>[wallet,quote.treasury].includes(k.pubkey.toBase58()))){
        // Immutable Lighthouse assertion program; restrict to known payment accounts.
        guards++;
      }else{throw Error('Payment rejected: unsupported instruction (PAY-06). Program: '+program+'; type: '+String(ix.data[0])+'; length: '+ix.data.length);}

    }
    if(transfers!==1||memos!==1||limits>1||prices>1||guards>3)throw Error('Payment rejected: unexpected instruction count (PAY-07).');
    if(units<1||units>1400000||(BigInt(limits?units:400000)*microPrice+999999n)/1000000n>100000n)throw Error('Payment rejected: priority fee exceeds 0.0001 SOL or compute limit is invalid (PAY-08). Lower the wallet priority fee and retry.');
  }
  const receipt={...quote,signature:encode(signed.signature),transaction:Array.from(signed.serialize())};
  localStorage.setItem(storageKey(wallet),JSON.stringify(receipt));
  sessionStorage.removeItem(key);
}
