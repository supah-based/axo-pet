import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { handleScoutRush } from '../apps/pet-api/src/hatchery-scout-rush.cjs';
import { createScoutRush, SCOUT_RUSH_XP_REASON_CODES } from '../packages/pet-domain/src/scout-rush.cjs';

const key = randomBytes(32);
const owner = '0x' + 'a'.repeat(40);
const rival = '0x' + 'b'.repeat(40);
const start = Date.UTC(2026, 9, 15, 12);
const day = 86_400_000;
const game = n => String(n).padStart(24, 'X');

function signed(changes = {}) {
  const proof = { version: 1, gameId: game(1), owner, finishedAt: start, correct: 3, rivalCorrect: 1,
    answered: 3, rivalAnswered: 2, issuedAt: start, ...changes };
  const msg = ['axo-scout-rush/v1', proof.gameId, proof.owner, proof.finishedAt, proof.correct, proof.rivalCorrect,
    proof.answered, proof.rivalAnswered, proof.issuedAt];
  return { proof, mac: createHmac('sha256', key).update(JSON.stringify(msg)).digest('hex') };
}

// Model the host's single synchronous writer. Each request gets an isolated
// read. All further reads, including retries, see only the saved JSON.
function fixture({ secret = key.toString('hex'), fault = '', cutoff = start + 7 * day } = {}) {
  let database = { players: Object.fromEntries([owner, rival].map(id =>
    [id, { id, ownerAddress: id, walletVerified: true, pet: { xp: 15, genesisId: 'pet-' + id } }])),
    ledger: [], events: [] };
  let clock = start;
  let writes = 0;
  const epochWindow = time => ({
    id: time < cutoff - 7 * day ? 'week-0' : time < cutoff ? 'week-1' : 'week-2', status: 'OPEN',
    startMs: fault === 'window' ? undefined : time < cutoff ? cutoff - 7 * day : cutoff,
    endMs: time < cutoff ? cutoff : cutoff + 7 * day,
  });
  const deps = {
    secret, now: () => clock, epochWindow,
    requirePlayer(wallet) {
      const state = structuredClone(database);
      return { player: state.players[wallet], owner: wallet, state };
    },
    requireXpParticipation: player => ({ complete: !player.incomplete }),
    rewardEntries: state => state.ledger,
    queueEpochLedgerReward(state, { player, ...reward }) {
      if (fault === 'ledger') throw Error('ledger_offline');
      if (fault === 'ignored') return;
      assert.ok(reward.amount <= SCOUT_RUSH_XP_REASON_CODES[reward.reasonCode].maximumXp);
      state.ledger.push({ ...reward, playerId: player.id, displayEpochId: epochWindow(Date.parse(reward.attributedAt)).id });
    },
    recordEvent: (state, type, id, fields) => state.events.push({ type, id, fields }),
    saveState(state) {
      if (fault === 'save') throw Error('save_failed');
      database = JSON.parse(JSON.stringify(state));
      writes++;
    },
  };
  return {
    at(time) { clock = time; },
    post(body = signed(), wallet = owner) {
      return handleScoutRush({ submitScoutRush: createScoutRush(deps).submit }, wallet, body);
    },
    read: (id = owner) => createScoutRush(deps).capability(database, id),
    get state() { return database; }, get writes() { return writes; },
  };
}

test('two actual players earn independent Pet and Epoch XP, recovered once from the native ledger', () => {
  const f = fixture();
  const wallet = '0x' + 'A'.repeat(40);
  const { receipt } = f.post(signed(), wallet);
  assert.match(receipt.id, /^[a-f0-9]{64}$/);
  assert.deepEqual(receipt, { version: 1, id: receipt.id, owner, gameId: game(1), finishedAt: start,
    epochId: 'week-1', correct: 3, rivalCorrect: 1, petXp: 8, epochXp: 8 });
  assert.deepEqual(f.read(), { version: 1, eligible: true, epochId: 'week-1', startsAt: start, endsAt: start + 7 * day, previousEpochId: 'week-0', receipts: [receipt] });
  assert.deepEqual(f.read(rival).receipts, []);
  const peer = f.post(signed({ owner: rival, correct: 1, rivalCorrect: 3, answered: 2, rivalAnswered: 3 }), rival).receipt;
  assert.notEqual(peer.id, receipt.id);
  assert.equal(peer.epochXp, 2);
  assert.equal(peer.petXp, 2);
  assert.deepEqual(f.read(rival).receipts, [peer]);

  // First POST response lost. Rotate the proof timestamp and reload the store.
  f.at(start + 150_000);
  assert.deepEqual(f.post(signed({ issuedAt: start + 150_000 })), { receipt });
  assert.throws(() => f.post(signed({ issuedAt: start + 150_000, correct: 2 })), /game_conflict/);
  assert.equal(f.writes, 2);
  assert.equal(f.state.players[owner].pet.xp, 23);
  assert.equal(f.state.players[rival].pet.xp, 17);
  assert.deepEqual(f.state.ledger.map(row => row.amount), [8, 2]);
  assert.deepEqual(f.state.events.map(row => row.fields.xp), [8, 2]);
  for (const row of f.state.ledger) {
    assert.equal(row.reasonCode, 'SCOUT_RUSH');
    assert.equal(row.countsAsReceipt, false);
    assert.match(row.evidenceHash, /^0x[0-9a-f]{64}$/);
    assert.match(row.sourceHash, /^0x[0-9a-f]{64}$/);
  }
  assert.ok(!JSON.stringify(f.state).includes(signed().mac));
  assert.ok(!JSON.stringify(f.state).includes(key.toString('hex')));
});

test('rejects browser-supplied identity, payouts, invalid results, proofs and participation', () => {
  const f = fixture();
  assert.throws(() => f.post(signed(), null), /wallet_session_required/);
  assert.throws(() => f.post(signed(), rival), /invalid_proof/);
  for (const patch of [{ owner: owner.toUpperCase() }, { gameId: 'short' }, { version: 2 }, { xp: 8 },
    { finishedAt: start + 1 }, { issuedAt: start + 5001 }, { issuedAt: String(start) }, { correct: -1 },
    { correct: 3.1 }, { correct: 4 }, { answered: 2 }, { rivalCorrect: 3 }, { answered: 1, correct: 1 },
    { rivalAnswered: 1 }, { rivalAnswered: 4 }]) assert.throws(() => f.post(signed(patch)), /invalid_proof|expired/);
  assert.throws(() => f.post({ ...signed(), owner }), /invalid_proof/);
  assert.throws(() => f.post({ ...signed(), proof: signed({ correct: 2 }).proof }), /invalid_proof/);
  assert.throws(() => f.post(signed({ correct: 0 })), /no_points/);
  assert.equal(f.writes, 0);
  for (const secret of [null, 'not-configured', randomBytes(32).toString('hex') + ' ']) {
    const off = fixture({ secret });
    assert.equal(off.read(), null);
    assert.throws(() => off.post(), /unavailable/);
  }
  for (const patch of [{ incomplete: true }, { pet: null }, { pet: { xp: 10 } }, { walletVerified: false },
    { moderation: { status: 'SUSPENDED' } }, { moderation: { alphaMining: { status: 'BLOCKED' } } }]) {
    const gated = fixture();
    Object.assign(gated.state.players[owner], patch);
    assert.equal(gated.read().eligible, false);
    assert.throws(() => gated.post(), /passport_required|pet_not_hatched|suspended|blocked/);
    assert.equal(gated.writes, 0);
  }
});

test('fresh attestations only, current open epoch required, no retroactive or cross-epoch awards', () => {
  const missing = fixture({ fault: 'window' });
  assert.equal(missing.read(), null);
  assert.throws(() => missing.post(), /epoch_closed/);
  const f = fixture({ cutoff: start + 100_000 });
  f.at(start + 90_001);
  assert.throws(() => f.post(), /expired/);
  f.at(start + 90_000);
  const { receipt } = f.post();
  f.at(start + 100_001);
  const retry = signed({ issuedAt: start + 100_001 });
  assert.deepEqual(f.post(retry), { receipt });
  assert.throws(() => f.post(signed({ issuedAt: start + 100_001, gameId: game(2) })), /epoch_closed/);
  assert.deepEqual(f.read(), { version: 1, eligible: true, epochId: 'week-2', startsAt: start + 100_000, endsAt: start + 100_000 + 7 * day, previousEpochId: 'week-1', receipts: [receipt] });
  f.at(start + day);
  assert.deepEqual(f.read().receipts, []);
  assert.throws(() => f.post(signed({ issuedAt: start + day })), /expired/);
  f.at(start + 3 * day);
  assert.throws(() => f.post(signed({ finishedAt: start + 3 * day, issuedAt: start + 3 * day })), /game_conflict/);
  assert.equal(f.writes, 1);
  for (const field of ['epochResults', 'epochSettlements']) {
    const closed = fixture();
    closed.state[field] = { 'week-1': {} };
    assert.equal(closed.read().eligible, false);
    assert.throws(() => closed.post(), /epoch_closed/);
    assert.equal(closed.writes, 0);
  }
});

test('cap uses the full UTC finish date, with partial awards, fresh daily allowance and exact readback', () => {
  const f = fixture();
  f.post();
  f.post(signed({ gameId: game(2) }));
  assert.equal(f.post(signed({ gameId: game(3), rivalCorrect: 3, rivalAnswered: 3 })).receipt.epochXp, 6);
  f.at(start + day - 1);
  const late = n => signed({ gameId: game(n), finishedAt: start + 1, issuedAt: start + day - 1 });
  const { receipt } = f.post(late(4));
  assert.equal(receipt.petXp, 2);
  assert.equal(receipt.epochXp, 2);
  assert.deepEqual(f.post(late(4)), { receipt });
  assert.throws(() => f.post(late(5)), /daily_limit/);
  f.at(start + day);
  // Earlier receipts are gone from GET, but still count against late games.
  assert.deepEqual(f.read().receipts, [receipt]);
  assert.throws(() => f.post(late(5)), /daily_limit/);
  assert.equal(f.post(signed({ gameId: game(6), finishedAt: start + day, issuedAt: start + day })).receipt.epochXp, 8);
  assert.equal(f.state.players[owner].pet.xp, 15 + 24 + 8);
  assert.equal(f.writes, 5);
});

test('no Pet-only writes on host errors, ignored ledger writes or corrupt receipts', () => {
  for (const fault of ['ledger', 'ignored', 'save']) {
    const f = fixture({ fault });
    assert.throws(() => f.post(), /ledger_offline|ledger_invalid|save_failed/);
    assert.equal(f.state.players[owner].pet.xp, 15);
    assert.equal(f.writes, 0);
    assert.deepEqual(f.read().receipts, []);
  }
  const f = fixture();
  f.post();
  f.state.ledger[0].sourceId = 'truncated';
  assert.equal(f.read(), null);
  assert.throws(() => f.post(), /ledger_invalid/);
  assert.equal(f.writes, 1);
});

test('host migration input wires the signed snapshot, write and independent XP policy', async () => {
  const src = await readFile(new URL('../packages/pet-domain/src/engine.js', import.meta.url), 'utf8');
  assert.match(src, /scoutRush\.capability\(state, owner\)/);
  assert.match(src, /submitScoutRush: scoutRush\.submit/);
  assert.match(src, /SCOUT_RUSH_XP_REASON_CODES\[reasonCode\]/);
});
