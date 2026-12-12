import test from 'node:test';
import assert from 'node:assert/strict';
import {
  entryLamports,
  entryMemo,
  MEMO_PROGRAM,
  SYSTEM_PROGRAM,
  verifySolEntry,
} from './entry-sol.mjs';

const quote = {
  id: 'quote',
  wallet: 'player',
  treasury: 'treasury',
  raw_amount: '30000000',
  created_at: '2026-12-14T12:00:00Z',
  expires_at: '2026-12-14T12:02:00Z',
};
function payment() {
  return {
    blockTime: Date.parse('2026-12-14T12:01:00Z') / 1000,
    meta: { err: null },
    transaction: {
      signatures: ['signature'],
      message: {
        accountKeys: [{ pubkey: 'player', signer: true }],
        instructions: [
          {
            programId: SYSTEM_PROGRAM,
            parsed: {
              type: 'transfer',
              info: {
                source: 'player',
                destination: 'treasury',
                lamports: 30000000,
              },
            },
          },
          { programId: MEMO_PROGRAM, parsed: entryMemo(quote.id) },
        ],
      },
    },
  };
}

test('quotes exactly $3 in SOL rounded up to a lamport', () => {
  assert.equal(entryLamports('100.00'), '30000000');
  assert.equal(entryLamports('7'), '428571429');
  for (const value of ['0', '-1', 'NaN', '1e2', null])
    assert.equal(entryLamports(value), null);
});

test('requires a successful, exact transfer from the quoted wallet to the quoted treasury', () => {
  assert.equal(verifySolEntry(payment(), quote, 'signature'), true);
  assert.equal(
    verifySolEntry(payment(), { ...quote, treasury: null }, 'signature'),
    false,
  );
  assert.equal(
    verifySolEntry(payment(), { ...quote, treasury: 'player' }, 'signature'),
    false,
  );
  for (const mutation of [
    (tx) =>
      (tx.transaction.message.instructions[0].parsed.info.destination =
        'wrong'),
    (tx) => tx.transaction.message.instructions[0].parsed.info.lamports--,
    (tx) =>
      (tx.transaction.message.instructions[0].parsed.info.source = 'other'),
    (tx) => (tx.transaction.message.accountKeys[0].signer = false),
    (tx) =>
      (tx.transaction.message.instructions[1].parsed = entryMemo('different')),
    (tx) => (tx.meta.err = {}),
    (tx) => (tx.blockTime += 120),
  ]) {
    const tx = payment();
    mutation(tx);
    assert.equal(verifySolEntry(tx, quote, 'signature'), false);
  }
});
