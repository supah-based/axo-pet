'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const identity = require('../packages/pet-domain/src/arena-identity');
const { buildPetNftMetadata } = require('../packages/pet-domain/src/pet-nft');

const owner = `0x${'a'.repeat(40)}`;
const other = `0x${'b'.repeat(40)}`;
const now = Date.parse('2026-10-24T11:00:00Z');
const proof = id => ({ providerUserId: id, handle: `player${id}`, verifiedAt: new Date(now).toISOString(), verification: 'PLATFORM_VERIFIED' });
const identities = () => ({ x: proof('81'), telegram: proof('82') });
const legacy = (genesisId = 'AXO-000098967F') => ({
  ownerAddress: owner, social: { identities: identities() },
  pet: { genesisId, xp: 470, nft: { tokenId: '37', status: 'MINTED_SOULBOUND' } },
});

// Run the actual engine with only its omitted host ports stubbed. In
// particular, read a serialized state on every request to catch missing writes.
function fixture() {
  const file = require.resolve('../packages/pet-domain/src/engine.js');
  const sourceRequire = createRequire(file);
  let serialized;
  const ports = {
    './state-repository': { createHatcheryStateRepository({ defaultState, migrateState }) {
      return {
        read: () => serialized ? migrateState(JSON.parse(serialized)) : defaultState(),
        write: state => { serialized = JSON.stringify(state); },
      };
    } },
    '../lib/state-store': { readJson: () => ({}) },
    './alpha-protocol': { petBindAction: value => value },
    './alpha-reward-ledger': { emptyAlphaRewards: () => ({}), normalizeAlphaRewards: item => item, rewardEntries: () => [], excludeOpenPetRewards: () => [] },
    './alpha-dashboard': { epochWindow: () => ({ id: 'TEST' }) },
    './pet-visual-v5': { v5BaseUrl: () => 'https://example.test/' },
  };
  const hostRequire = id => {
    if (ports[id]) return ports[id];
    try { sourceRequire.resolve(id); } catch { return {}; }
    return sourceRequire(id);
  };
  const adapter = { exports: {} };
  compileFunction(readFileSync(file, 'utf8'), ['require', 'module'], { filename: file })(hostRequire, adapter);
  const api = adapter.exports.createHatcheryEngine({ now: () => now });
  return { api, data: () => JSON.parse(serialized), restore: value => { serialized = JSON.stringify(value); } };
}

test('non-referral wallet needs both verified IDs, gets one server hatch and cannot replace it', () => {
  const { api, data } = fixture();
  assert.deepEqual(api.snapshot(owner).enrollment, { version: 2, x: false, telegram: false, canHatch: false });
  assert.throws(() => api.hatch(owner, 'Baby'), /arena_passport_required/);
  assert.throws(() => api.linkVerifiedSocialIdentity(owner, 'x', { ...proof('81'), verification: 'MANUAL' }), /platform_identity_invalid/);
  api.linkVerifiedSocialIdentity(owner, 'x', proof('81'));
  assert.throws(() => api.hatch(owner, 'Baby'), /arena_passport_required/);
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'x', proof('81')), /x_identity_already_linked/);
  api.linkVerifiedSocialIdentity(owner, 'telegram', proof('82'));
  assert.deepEqual(api.snapshot(owner).enrollment, { version: 2, x: true, telegram: true, canHatch: true });
  const result = api.hatch(owner, 'Baby');
  const { genesisId, arena } = result.pet;
  assert.match(genesisId, /^AXO-[0-9A-F]{10}$/);
  assert.equal(arena.form, parseInt(genesisId.slice(4), 16) % 10);
  assert.equal(arena.selection, 'random');
  assert.equal(arena.locked, true);
  assert.equal(arena.identityVerified, true);
  assert.deepEqual(arena, api.arenaForNft(owner));
  assert.equal(data().arenaIdentity.pending[owner], undefined);
  assert.equal(JSON.stringify(result).includes('providerUserId'), false);
  assert.throws(() => api.hatch(owner, 'Another'), /pet_already_hatched/);
  assert.throws(() => api.chooseArenaForm(owner, { form: 0 }), /arena_form_locked/);
  assert.throws(() => api.replacePet(owner, { expectedGenesisId: genesisId }), /replacement_disabled/);
  assert.throws(() => api.replacementPreview(owner), /replacement_disabled/);
});

test('relink, delete, reconnect and a fresh wallet cannot unlock another hatch', () => {
  const { api } = fixture();
  for (const [platform, receipt] of Object.entries(identities())) api.linkVerifiedSocialIdentity(owner, platform, receipt);
  const { arena, genesisId } = api.hatch(owner, 'Baby').pet;
  api.unlinkSocialIdentity(owner, 'x');
  assert.equal(api.snapshot(owner).pet.arena.identityVerified, false);
  assert.throws(() => api.arenaForNft(owner), /arena_passport_required/);
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'x', { ...proof('81'), handle: 'newname' }), /x_identity_already_linked/);
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'x', proof('081')), /platform_identity_invalid/);
  api.linkVerifiedSocialIdentity(owner, 'x', proof('83'));
  assert.deepEqual(api.arenaForNft(owner), arena);
  api.deleteAccount(owner, { expectedGenesisId: genesisId });
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'x', proof('81')), /x_identity_already_linked/);
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'x', proof('83')), /x_identity_already_linked/);
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'telegram', proof('82')), /telegram_identity_already_linked/);
  assert.throws(() => api.hatch(owner, 'Again'), /arena_wallet_already_bound/);
  assert.equal(api.snapshot(owner).enrollment.canHatch, false);
});

test('legacy NFT keeps XP and ownership during verification, then chooses exactly one form and no new rolls', () => {
  const { api, data, restore } = fixture();
  for (const [platform, receipt] of Object.entries(identities())) api.linkVerifiedSocialIdentity(owner, platform, receipt);
  api.hatch(owner, 'Keeper');
  const prior = data();
  delete prior.arenaIdentity;
  const player = prior.players[owner];
  delete player.arenaBirth;
  const { pet } = legacy();
  player.social.identities.telegram = null;
  Object.assign(player.pet, pet);
  restore(prior);
  assert.equal(api.snapshot(owner).pet.arena.canChoose, false);
  assert.throws(() => api.chooseArenaForm(owner, { form: 0 }), /arena_passport_required/);
  api.linkVerifiedSocialIdentity(owner, 'telegram', proof('82'));
  const initial = api.snapshot(owner).pet.arena;
  assert.deepEqual(initial, { genesisId: pet.genesisId, version: 2, selection: 'legacy', locked: false, canChoose: true, identityVerified: true, form: 9, trait: 9, passive: 9, styleRoll: 9 });
  assert.throws(() => api.arenaForNft(owner), /arena_form_selection_required/);
  for (const bad of [null, 5, { form: '1' }, { form: 10 }, { form: -1 }, { form: 1.1 }, { form: 2, trait: 4 }]) {
    assert.throws(() => api.chooseArenaForm(owner, bad), /arena_form_invalid/);
  }
  const before = data().players[owner].pet;
  const selected = api.chooseArenaForm(owner, { form: 0 });
  assert.deepEqual(selected.pet.arena, { ...initial, canChoose: false, locked: true, form: 0 });
  assert.deepEqual(api.arenaForNft(owner), selected.pet.arena);
  assert.deepEqual(data().players[owner].pet, before);
  assert.throws(() => api.chooseArenaForm(owner, { form: 9 }), /arena_form_locked/);
  assert.equal(data().events.filter(row => row.type === 'ARENA_FORM_SELECTED').length, 1);
});

test('duplicate IDs, past disconnects and collisions never grant a new enrollment', () => {
  const player = legacy();
  const prior = createHash('sha256').update('55').digest('hex');
  const state = identity.initialize({
    players: { [owner]: player, [other]: legacy('AXO-0000000000') },
    events: [{ type: 'SOCIAL_IDENTITY_PLATFORM_VERIFIED', playerId: owner, petGenesisId: player.pet.genesisId, metadata: { platform: 'x', providerUserIdHash: prior } }],
  });
  assert.equal(identity.snapshot(state, owner).canChoose, false);
  assert.equal(identity.snapshot(state, other).canChoose, false);
  assert.throws(() => identity.reserveSocialLink(state, other, 'x', proof('55')), /x_identity_already_linked/);
  const stranger = legacy();
  stranger.social.identities = { x: proof('99'), telegram: proof('98') };
  assert.throws(() => identity.enroll(state, `0x${'c'.repeat(40)}`, stranger), /arena_genesis_collision/);
  assert.throws(() => identity.initialize({ players: state.players }), /arena_registry_missing/);
  const conflicts = identity.initialize({ players: { [owner]: legacy(), [other]: legacy() } });
  assert.equal(identity.snapshot(conflicts, owner), null);
  assert.throws(() => identity.requireEnrollment(conflicts, other), /arena_passport_required/);
});

test('new NFT metadata uses the exact fighter image and labels without changing V4 hashes or original NFT fields', () => {
  const coats = ['axo', 'runner', 'cat', 'pup', 'frog', 'penguin', 'capy', 'bandit', 'chad', 'ape'];
  for (const [form, coat] of coats.entries()) {
    const player = legacy(`AXO-${form.toString(16).padStart(10, '0')}`);
    const state = identity.initialize({ players: {} });
    identity.enroll(state, owner, player);
    state.players[owner] = player;
    const arena = identity.requireEnrollment(state, owner);
    const input = {
      pet: player.pet, imageUri: 'ipfs://art/v4',
      state: {
        genesisId: player.pet.genesisId, stateHash: 'fixture-state', dnaHash: 'fixture-dna',
        lineage: { label: 'Fixture' }, growth: { level: 2, label: 'Kid' },
        visual: { schema: 'AXO_PET_VISUAL_STATE_V4_3', role: { name: 'Test' }, layers: Array.from({ length: 8 }, () => ({ slot: 'pet' })) },
      },
    };
    const baseline = buildPetNftMetadata(input);
    const withArena = buildPetNftMetadata({ ...input, arena });
    const next = buildPetNftMetadata({
      ...input, arena,
      imageUri: 'ipfs://art/arena.png',
      previousMetadataUri: 'ipfs://metadata/previous',
    });
    assert.equal(next.image, 'ipfs://art/arena.png');
    assert.equal(next.properties.previousMetadataUri, 'ipfs://metadata/previous');
    assert.equal(next.properties.dnaHash, baseline.properties.dnaHash);
    assert.equal(next.properties.stateHash, baseline.properties.stateHash);
    const data = withArena.properties.arena;
    assert.equal(data.image, `https://streams.axo.vision/pet/arena-${coat}-idle.webp`);
    assert.equal(data.traitName, 'Gas Surge');
    assert.equal(data.passiveName, 'Buy the Dip');
    assert.equal(data.styleName, 'Early Buyer');
    assert.equal(data.traitRarity, 'Common');
    assert.equal(data.identityVerified, undefined);
    assert.ok(withArena.attributes.find(item => item.trait_type === 'Arena Form' && item.value === data.formName));
    delete withArena.properties.arena;
    withArena.attributes.length = baseline.attributes.length;
    assert.deepEqual(withArena, baseline);
    for (const patch of [{ form: (form + 1) % 10 }, { trait: 3 }, { version: 3 }, { locked: false }, { identityVerified: false }]) {
      assert.throws(() => buildPetNftMetadata({ ...input, arena: { ...arena, ...patch } }), /arena_enrollment/);
    }
  }
});

test('pre-hatch verification survives an invitation and unlocks exactly the same profile', () => {
  const { api, data, restore } = fixture();
  api.linkVerifiedSocialIdentity(owner, 'x', proof('81'));
  assert.equal(api.ownerForVerifiedSocialIdentity('x', '81'), owner);
  const state = data();
  state.crewMissions.webReferralStarts[owner] = {
    id: 'ad72febf-c568-4626-8269-6ac68ef55b1f', sourceChannel: 'WEB', claimantWallet: owner,
    status: 'PENDING_ACTIVATION', startedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60000).toISOString(), referrerPlayerId: other,
  };
  restore(state);
  api.linkVerifiedSocialIdentity(owner, 'telegram', proof('82'));
  assert.equal(api.snapshot(owner).enrollment.canHatch, true);
  api.unlinkSocialIdentity(owner, 'x');
  assert.equal(api.snapshot(owner).enrollment.canHatch, false);
  api.linkVerifiedSocialIdentity(owner, 'x', proof('81'));
  assert.equal(api.hatch(owner, 'Pet').pet.arena.identityVerified, true);
  assert.throws(() => api.linkVerifiedSocialIdentity(other, 'x', proof('81')), /x_identity_already_linked/);
});

test('legacy social accounts cannot be passed off as complete, and a valid new mint receipt still needs verified enrollment', () => {
  const { api, data, restore } = fixture();
  for (const [platform, receipt] of Object.entries(identities())) api.linkVerifiedSocialIdentity(owner, platform, receipt);
  const { genesisId } = api.hatch(owner, 'Happy').pet;
  const { petNftGenesisHash, petNftTokenId, V4_VISUAL_REVISION } = require('../packages/pet-domain/src/pet-nft');
  api.unlinkSocialIdentity(owner, 'telegram');
  const receipt = {
    genesisHash: petNftGenesisHash(genesisId), tokenId: petNftTokenId(genesisId), contractAddress: other,
    transactionHash: `0x${'f'.repeat(64)}`, dnaHash: `0x${'c'.repeat(64)}`, stateHash: `0x${'d'.repeat(64)}`,
    metadataRevision: 1, gearRevision: 0, level: 1, activeEnvironment: 0, specialization: 0,
    metadataUri: 'ipfs://metadata', imageUri: 'ipfs://image', visualRevision: V4_VISUAL_REVISION,
    layerAssetIds: Array.from({ length: 8 }, (_, i) => `layer${i}`), blockNumber: 1,
  };
  assert.throws(() => api.recordPetNftMint(owner, receipt), /arena_passport_required/);
  const unlinked = data();
  unlinked.players[owner].social.identities.telegram = { ...proof('82'), verification: 'WALLET_SIGNATURE_ATTESTED' };
  restore(unlinked);
  assert.equal(api.snapshot(owner).pet.arena.identityVerified, false);
  assert.throws(() => api.recordPetNftMint(owner, receipt), /arena_passport_required/);
  const existing = data();
  Object.assign(existing.players[owner].pet.nft, { status: 'MINTED_SOULBOUND', transactionHash: receipt.transactionHash, tokenId: receipt.tokenId });
  restore(existing);
  assert.equal(api.recordPetNftMint(owner, receipt).pet.nft.tokenId, receipt.tokenId);
});
