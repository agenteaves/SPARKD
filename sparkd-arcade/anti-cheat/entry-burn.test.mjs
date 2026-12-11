import test from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyEntryBurn,
  SPARKD_MINT,
  TOKEN_2022,
  MEMO_PROGRAM,
} from './entry-burn.mjs';

const quote = {
  id: '079f0dc7-eeef-40b0-b16e-c4dc8e84f400',
  wallet: 'wallet',
  raw_amount: 123456,
  created_at: '2026-12-07T12:00:00.100Z',
  expires_at: '2026-12-07T12:02:00.000Z',
};
function fixture() {
  return {
    blockTime: Date.parse('2026-12-07T12:01:00.000Z') / 1000,
    meta: { err: null },
    transaction: {
      signatures: ['signature'],
      message: {
        accountKeys: [{ pubkey: quote.wallet, signer: true }],
        instructions: [
          {
            programId: TOKEN_2022,
            parsed: {
              type: 'burnChecked',
              info: {
                mint: SPARKD_MINT,
                authority: quote.wallet,
                tokenAmount: { amount: '123456', decimals: 6 },
              },
            },
          },
          {
            programId: MEMO_PROGRAM,
            parsed: 'SPARKD runner entry:' + quote.id,
          },
        ],
      },
    },
  };
}
test('a finalized matching burn can unlock an entry', () => {
  assert.equal(verifyEntryBurn(fixture(), quote, 'signature'), true);
});
test('wrong signer, amount, mint, quote, signature, failure and expiry are rejected', () => {
  const mutations = [
    (tx) => (tx.transaction.message.accountKeys[0].signer = false),
    (tx) =>
      (tx.transaction.message.instructions[0].parsed.info.tokenAmount.amount =
        '123455'),
    (tx) => (tx.transaction.message.instructions[0].parsed.info.mint = 'other'),
    (tx) => (tx.transaction.message.instructions[1].parsed = 'SPARKD entrant'),
    (tx) => (tx.transaction.signatures[0] = 'different'),
    (tx) => (tx.meta.err = { InstructionError: [0, 'error'] }),
    (tx) => (tx.blockTime += 61),
    (tx) =>
      tx.transaction.message.instructions.push(
        tx.transaction.message.instructions[0],
      ),
  ];
  for (const mutate of mutations) {
    const transaction = fixture();
    mutate(transaction);
    assert.equal(verifyEntryBurn(transaction, quote, 'signature'), false);
  }
});
