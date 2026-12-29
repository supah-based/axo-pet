import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { NETWORK, solanaFeed } from '../packages/pet-domain/src/solana-scout.cjs';
import { createChainNominations } from '../packages/pet-domain/src/chain-nominations.cjs';
import { handleSolanaFeed } from '../apps/pet-api/src/hatchery-solana-feed.cjs';
import { createSolanaQuest } from '../apps/hatchery-web/solana-quest.mjs';
import { prepareQuest } from '../scripts/prepare-solana-quest.mjs';

const mint = 'So11111111111111111111111111111111111111112';
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const programs = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const reference = NETWORK + ':' + mint;
const body = data => ({ type: 'contract_scout', taskId: 'auto_chain_project', data });
const address = '0x' + 'a'.repeat(40);
const rpc = 'https://test.invalid';
function fixture({ enabled = true, change = () => {}, onAccount = () => {}, failure = false } = {}) {
  const owner = 'fixture-owner', other = 'fixture-peer';
  let time = Date.UTC(2026, 9, 18, 23, 59, 50), writes = 0;
  let state = { players: Object.fromEntries([owner, other].map(id =>
    [id, { id, ownerAddress: id, pet: { xp: 35, genesisId: 'fixture-genesis-' + id }, moderation: {} }])),
    crossChainNominations: [], ledger: [], events: [] };
  const calls = [];
  const fetchImpl = async (url, opts) => {
    assert.equal(url, rpc + '/');
    assert.equal(opts.redirect, 'error');
    const { method, params, id } = JSON.parse(opts.body);
    calls.push(method);
    let result;
    if (method === 'getGenesisHash') result = genesis;
    else if (method === 'getSlot') { assert.deepEqual(params, [{ commitment: 'finalized' }]); result = 300; }
    else {
      assert.equal(method, 'getAccountInfo');
      assert.deepEqual(params[1], { encoding: 'jsonParsed', commitment: 'finalized', minContextSlot: 300 });
      await onAccount(state, params[0]);
      result = { context: { slot: 301 }, value: { owner: programs[0], executable: false,
        data: { program: 'spl-token', parsed: { type: 'mint', info: { isInitialized: true, decimals: 9, supply: '999' } } } } };
    }
    const reply = { jsonrpc: '2.0', id, result };
    change(reply, method);
    return Response.json(reply);
  };
  const service = createChainNominations({
    now: () => time, solanaRpcUrl: enabled ? rpc : null, fetchImpl,
    requirePlayer(id) {
      const current = structuredClone(state);
      if (!current.players[id]) throw Error('pet_not_hatched');
      return { owner: id, state: current, player: current.players[id] };
    },
    requireXpParticipation: p => ({ complete: !p.incomplete }),
    requireCanonicalAxoQuestAccess(s, p) { if (p.blocked) throw Error('canonical_axo_corroboration_required'); },
    normalizeAddress: a => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) ? a.toLowerCase() : null,
    subjectKey: (id, a) => 'eip155:' + id + ':' + a, sanitizeProjectEnrichment: x => x, xpAwarded: 8,
    feedReply: () => 'fed',
    queueEpochLedgerReward(s, { player, ...entry }) {
      if (failure) throw Error('ledger_unavailable');
      s.ledger.push({ ...entry, playerId: player.id });
    },
    epochWindow: () => ({ id: 'AXO-2026-W42' }),
    recordEvent: (s, name, id, fields) => s.events.push({ name, id, fields }),
    saveState(s) { state = s; writes++; },
    snapshot: id => ({ hatched: true, pet: structuredClone(state.players[id].pet), solanaScout: service.capability(state, id) }),
  });
  const engine = { contribute: service.submit };
  const send = (data = reference, id = owner) => handleSolanaFeed(engine, id, body(data));
  function evm(chainId) {
    const chainProof = { chainId, address, subjectKey: 'eip155:' + chainId + ':' + address, caipNetworkId: 'eip155:' + chainId,
      codeObserved: true, source: 'EXPLICIT_CHAIN_LATEST_CODE_CHECK', proof: 'CODE_OBSERVED_NOT_CONTRACT_OR_FINALITY_VERIFIED' };
    return service.submit(owner, { ...body(address), taskId: 'cross_chain_nomination', chainId }, { chainProof });
  }
  return { send, evm, owner, other, calls, service, nextDay() { time += 20000; },
    get state() { return state; }, get writes() { return writes; }, get player() { return state.players[owner]; } };
}

test('mainnet references stay case sensitive and cannot replace EVM or supply a player, proof or award', () => {
  for (const raw of [mint, reference, 'https://solscan.io/token/' + mint, 'https://explorer.solana.com/address/' + mint])
    assert.equal(solanaFeed(body(raw)), mint);
  for (const data of ['solana:devnet:' + mint, 'https://solscan.io/token/' + mint + '?cluster=devnet', '1'.repeat(32), 'Z'.repeat(44)])
    assert.throws(() => solanaFeed(body(data)), /solana_invalid_mint/);
  for (const field of ['wallet', 'chainId', 'xpAwarded', 'chainProof', 'alphaCall'])
    assert.throws(() => solanaFeed({ ...body(mint), [field]: 'forged' }), /solana_invalid_mint/);
  assert.throws(() => handleSolanaFeed({}, '', body(mint)), /wallet_session_required/);
  assert.equal(handleSolanaFeed({}, null, body('eip155:8453:' + address)), null);
  assert.equal(solanaFeed({ ...body(mint), taskId: 'crew' }), null);
});

test('one verified mint writes one private Pet and Epoch receipt and survives a day change', async () => {
  const f = fixture();
  const { result, pet, solanaScout } = await f.send();
  assert.equal(pet.xp, 43);
  assert.equal(result.epochId, 'AXO-2026-W42');
  assert.equal(result.petXpAwarded, 8);
  assert.equal(result.epochXpAwarded, 8);
  assert.equal(result.nomination.proof.slot, 301);
  assert.equal(result.nomination.subjectKey, reference);
  assert.equal(result.nomination.chain, 'solana');
  assert.equal(result.nomination.consensusEligible, false);
  assert.equal(result.nomination.affectsProductionRanking, false);
  assert.equal('ownerAddress' in result.nomination, false);
  assert.equal('codeObserved' in result.nomination.proof, false);
  assert.equal(solanaScout.remainingToday, 2);
  assert.equal(f.state.ledger.length, 1);
  const event = f.state.ledger[0];
  assert.equal(event.receiptId, result.nomination.id);
  assert.equal(event.reasonCode, 'MULTICHAIN_CONTRACT_DISCOVERY');
  assert.equal(event.amount, 8);
  assert.equal(event.countsAsReceipt, true);
  assert.equal(event.evidenceHash, result.nomination.evidenceHash);
  assert.equal(event.sourceHash, result.nomination.sourceHash);
  await assert.rejects(f.send(mint), /duplicate/);
  f.nextDay();
  await assert.rejects(f.send(), /duplicate/);
  assert.equal(f.writes, 1);
  assert.equal(f.calls.length, 3);
  assert.equal((await f.send(mint, f.other)).pet.xp, 43);
});

test('Token-2022 is supported with independent case-sensitive subjects', async () => {
  const f = fixture({ change(r, m) {
    if (m === 'getAccountInfo') { r.result.value.owner = programs[1]; r.result.value.data.program = 'spl-token-2022'; }
  } });
  assert.equal((await f.send()).result.nomination.proof.program, programs[1]);
  const distinct = mint.replace('So', 'so');
  assert.equal((await f.send(distinct)).result.nomination.address, distinct);
});

test('wrong genesis, lagging slots, missing or executable accounts, token accounts and uninitialized mints cannot earn XP', async () => {
  for (const change of [
    (r, m) => { if (m === 'getGenesisHash') r.result = 'devnet'; },
    (r, m) => { if (m === 'getSlot') r.result = 0; },
    ...[x => x.context.slot = 299, x => x.value = null, x => x.value.owner = 'other',
      x => x.value.executable = true, x => x.value.data.parsed.type = 'account',
      x => x.value.data.parsed.info.isInitialized = false, x => x.value.data.parsed.info.supply = '-1']
      .map(fn => (r, m) => { if (m === 'getAccountInfo') fn(r.result); }),
    r => { r.id = 'mismatched'; }, () => { throw Error('provider credentials'); },
  ]) {
    const f = fixture({ change });
    await assert.rejects(f.send(), /solana_(invalid_mint|verification_unavailable)/);
    assert.equal(f.writes, 0); assert.equal(f.player.pet.xp, 35); assert.equal(f.state.ledger.length, 0);
  }
});

test('deployment, eligibility, concurrent player changes and failed ledger writes fail closed', async () => {
  const disabled = fixture({ enabled: false });
  await assert.rejects(disabled.send(), /unavailable/);
  assert.equal(disabled.service.capability(disabled.state, disabled.owner), null);
  const f = fixture();
  f.player.incomplete = true;
  await assert.rejects(f.send(), /passport/); f.player.incomplete = false;
  f.player.blocked = true;
  await assert.rejects(f.send(), /corroboration/); f.player.blocked = false;
  f.player.moderation.alphaMining = { status: 'BLOCKED' };
  await assert.rejects(f.send(), /wallet_blocked/);
  assert.equal(f.calls.length, 0);
  for (const [options, error] of [
    [{ failure: true }, /ledger_unavailable/],
    [{ onAccount: state => { state.players[f.owner].pet.genesisId = 'changed'; } }, /pet_changed/],
    [{ onAccount: state => { state.players[f.owner].incomplete = true; } }, /passport/],
  ]) {
    const other = fixture(options);
    await assert.rejects(other.send(), error);
    assert.equal(other.writes, 0); assert.equal(other.player.pet.xp, 35);
  }
});

test('an in-flight mint cannot overwrite newer XP or exceed the shared EVM daily limit', async () => {
  let open;
  const wait = new Promise(resolve => { open = resolve; });
  const f = fixture({ onAccount: () => wait });
  const started = f.send();
  await assert.rejects(f.send(), /busy/);
  for (const chainId of [8453, 56, 1]) {
    const r = await f.evm(chainId);
    assert.equal(r.result.nomination.chainId, chainId);
    assert.equal(r.result.nomination.proof.codeObserved, true);
  }
  open();
  await assert.rejects(started, /daily_limit/);
  assert.equal(f.player.pet.xp, 59);
  assert.equal(f.state.ledger.length, 3);
  f.nextDay();
  assert.equal((await f.send()).pet.xp, 67);
  assert.equal((await f.evm(5042)).pet.xp, 75);
});

test('quest handles only advertised support, case-safe prefill, receipts and changed host anchors', async () => {
  const f = fixture(), ui = createSolanaQuest(), result = await f.send();
  assert.equal(ui.choice(address, '8453', null), null);
  assert.equal(ui.choice(mint, 'auto', result.solanaScout).data, reference);
  assert.ok(ui.choice(mint, 'base', result.solanaScout).error);
  assert.ok(ui.choice(reference, 'auto', null).error);
  assert.ok(ui.choice(address, 'solana', result.solanaScout).error);
  assert.match(ui.receipt(result.result.nomination, mint), /8 Pet XP.*8 Epoch XP/);
  assert.match(ui.receipt(result.result.nomination, 'other'), /could not be verified/);
  assert.throws(() => prepareQuest('const changed = true;'), /anchor/);
  const engine = await readFile(new URL('../packages/pet-domain/src/engine.js', import.meta.url), 'utf8');
  assert.match(engine, /solanaScout: nominations\.capability\(state, owner\)/);
  assert.match(engine, /nominations\.submit\(address, input, context\)/);
  assert.match(engine, /xpAwarded: MULTICHAIN_CONTRACT_DISCOVERY_XP/);
});
