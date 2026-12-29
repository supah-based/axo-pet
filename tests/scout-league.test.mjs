import test from 'node:test';
import assert from 'node:assert/strict';
import { discoveryCredit } from '../packages/pet-domain/src/discovery-credit.cjs';

const args = { owner: '0x' + '1'.repeat(40), address: '0x' + 'a'.repeat(40), contributionId: 'find',
  epochId: 'AXO-2026-W48', provisional: 10, baseXp: 8 };
const row = { playerId: args.owner, sourceId: args.contributionId, displayEpochId: args.epochId,
  amount: 8, reasonCode: 'CONTRACT_DISCOVERY' };

test('read back a precise Robinhood discovery credit without changing the ledger', () => {
  const saved = Object.freeze([Object.freeze(row)]);
  const receipt = { contract: { chainId: 4663, address: args.address }, petXpAwarded: 10, epochXpAwarded: 8 };
  assert.deepEqual(discoveryCredit(saved, args), receipt);
  assert.deepEqual(discoveryCredit(saved, args), receipt);
  assert.equal(discoveryCredit([], { ...args, baseXp: 0 }).epochXpAwarded, 0);
});

test('missing, conflicting or foreign evidence cannot produce a positive award', () => {
  for (const patch of [{ playerId: 'other' }, { displayEpochId: 'AXO-2026-W47' }, { reasonCode: 'SCOUT_RUSH' },
    { sourceId: 'other' }, { amount: 7 }, { amount: '8' }]) {
    assert.equal(discoveryCredit([{ ...row, ...patch }], args).epochXpAwarded, undefined);
  }
  for (const rows of [[], null, [row, row]]) assert.equal(discoveryCredit(rows, args).epochXpAwarded, undefined);
});
