'use strict';

const { createHash } = require('node:crypto');

// Same immutable ordering as the Streams Arena V2 hatch ticket. Never derive
// traits from the selected form, wallet, gear, name, or a request parameter.
const FORMS = ['AXO', 'Runner', 'Cat', 'Shiba', 'Frog', 'Penguin', 'Capy', 'Bandit', 'Chad', 'Ape'];
const COATS = ['axo', 'runner', 'cat', 'pup', 'frog', 'penguin', 'capy', 'bandit', 'chad', 'ape'];
const TRAITS = ['Gas Surge', 'Vault Bastion', 'Rug Venom', 'Phantom Bid', 'Yield Bloom', 'MEV Static', 'Token Frost', 'Solar Pump', 'Moonshot', 'Diamond'];
const PASSIVES = ['Buy the Dip', 'Gas War', 'Dead Cat Bounce', 'Pack Pump', 'Liquidity Spring', 'Frozen Assets', 'Passive Yield', 'Airdrop Heist', 'Proof of Gains', 'Ape Escape'];
const STYLES = ['Early Buyer', 'Dip Scalper', 'Block Bid', 'Margin Call', 'Gas Sniper', 'Rug Catcher', 'Mint Rush', 'Short Squeeze', 'Genesis Block', 'Liquidator'];
const PROVIDERS = ['x', 'telegram'];
// JSON from browsers and historical previews cannot authorize a new metadata
// build, even if the caller copies a valid-looking legacy form and ticket.
const issuanceReads = new WeakSet();
const validGenesis = id => typeof id === 'string' && /^AXO-[0-9A-F]{10}$/.test(id);
const validForm = index => Number.isInteger(index) && index >= 0 && index < FORMS.length;
const rarity = index => index < 5 ? 'Common' : index < 8 ? 'Uncommon' : 'Rare';
const weighted = n => n < 60 ? Math.floor(n / 12) : n < 90 ? 5 + Math.floor((n - 60) / 10) : 8 + Math.floor((n - 90) / 5);

function hatchRoll(genesisId) {
  if (!validGenesis(genesisId)) throw new Error('arena_genesis_invalid');
  const ticket = parseInt(genesisId.slice(4), 16) % 10000000;
  return {
    version: 2, genesisId, form: ticket % 10, trait: weighted(Math.floor(ticket / 10) % 100),
    passive: weighted(Math.floor(ticket / 1000) % 100), styleRoll: weighted(Math.floor(ticket / 100000) % 100),
  };
}

function checkRoll(genesisId, record) {
  const birth = hatchRoll(genesisId);
  if (!record || record.genesisId !== genesisId || record.version !== birth.version
    || record.trait !== birth.trait || record.passive !== birth.passive || record.styleRoll !== birth.styleRoll
    || !validForm(record.form) || !['random', 'legacy'].includes(record.selection) || typeof record.locked !== 'boolean'
    || (record.selection === 'random' && !record.locked)
    || ((record.selection === 'random' || !record.locked) && record.form !== birth.form)) {
    throw new Error('arena_enrollment_invalid');
  }
  return { ...birth, form: record.form, selection: record.selection, locked: record.locked };
}

// A secondary, named view for future metadata. No passport fields or mutable
// display labels can be supplied by the caller. Never replaces the IPFS image.
function arenaMetadata(genesisId, snapshot) {
  if (!issuanceReads.has(snapshot)) throw new Error('arena_enrollment_untrusted');
  const roll = checkRoll(genesisId, snapshot);
  if (!roll.locked || snapshot.identityVerified !== true || snapshot.canChoose !== false) throw new Error('arena_enrollment_incomplete');
  return {
    ...roll,
    formName: FORMS[roll.form],
    image: `https://streams.axo.vision/pet/arena-${COATS[roll.form]}-idle.webp`,
    traitName: TRAITS[roll.trait], traitRarity: rarity(roll.trait),
    passiveName: PASSIVES[roll.passive], passiveRarity: rarity(roll.passive),
    styleName: STYLES[roll.styleRoll], styleRarity: rarity(roll.styleRoll),
  };
}

const digest = value => createHash('sha256').update(value).digest('hex');
const ownerKey = owner => digest(`wallet:${owner.toLowerCase()}`);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const validProviderId = id => typeof id === 'string' && /^[1-9]\d{0,23}$/.test(id);

function socialKey(provider, identity) {
  if (!PROVIDERS.includes(provider) || identity?.verification !== 'PLATFORM_VERIFIED'
    || !validProviderId(identity.providerUserId) || !Number.isFinite(Date.parse(identity.verifiedAt || ''))) return null;
  // Match the existing server's SOCIAL_IDENTITY_PLATFORM_VERIFIED receipt.
  return `${provider}:${digest(identity.providerUserId)}`;
}

function reserve(index, key, wallet) {
  // If two old records disagree neither wallet is silently awarded ownership.
  index[key] = index[key] && index[key] !== wallet ? 'conflict' : wallet;
}

// Called on the canonical private state. A missing registry on an already
// migrated player is a persistence error, never a new one-time form choice.
function initialize(state) {
  if (state.arenaIdentity !== undefined) {
    const { version, wallets, providers, origins, pending } = state.arenaIdentity || {};
    if (version !== 1 || ![wallets, providers, origins, pending].every(isObject)) throw new Error('arena_registry_invalid');
    return state;
  }
  const registry = { version: 1, wallets: {}, providers: {}, origins: {}, pending: {} };
  for (const [owner, player] of Object.entries(state.players)) {
    if (Object.hasOwn(player, 'arenaBirth')) throw new Error('arena_registry_missing');
    const wallet = ownerKey(owner);
    const id = player.pet?.genesisId;
    registry.wallets[wallet] = validGenesis(id) ? id : 'invalid';
    if (validGenesis(id)) {
      reserve(registry.origins, id, wallet);
      player.arenaBirth = { ...hatchRoll(id), selection: 'legacy', locked: false };
    }
    for (const provider of PROVIDERS) {
      const key = socialKey(provider, player.social?.identities?.[provider]);
      if (key) reserve(registry.providers, key, wallet);
    }
  }
  for (const [owner, tombstone] of Object.entries(state.soulboundPetTombstones || {})) {
    const wallet = ownerKey(owner);
    registry.wallets[wallet] = 'deleted';
    if (validGenesis(tombstone?.genesisId)) reserve(registry.origins, tombstone.genesisId, wallet);
  }
  for (const { type, metadata, playerId, petGenesisId } of state.events || []) {
    if (type !== 'SOCIAL_IDENTITY_PLATFORM_VERIFIED' || !petGenesisId || !playerId
      || !PROVIDERS.includes(metadata?.platform) || !/^[a-f0-9]{64}$/.test(metadata?.providerUserIdHash)) continue;
    reserve(registry.providers, `${metadata.platform}:${metadata.providerUserIdHash}`, ownerKey(playerId));
  }
  state.arenaIdentity = registry;
  return state;
}

function checkSocialLink(state, owner, provider, identity) {
  const key = socialKey(provider, identity);
  if (!key) throw new Error('platform_identity_invalid');
  const reservation = state.arenaIdentity.providers[key];
  if ((reservation && reservation !== ownerKey(owner)) || Object.entries(state.arenaIdentity.pending)
    .some(([other, pending]) => other !== owner && socialKey(provider, pending.pendingSocialIdentities?.[provider]) === key)) {
    throw new Error(`${provider}_identity_already_linked`);
  }
  return key;
}

function enrollment(state, owner, player) {
  const { wallets, providers } = state.arenaIdentity;
  const wallet = ownerKey(owner);
  function linked(provider) {
    const key = socialKey(provider, player.social?.identities?.[provider]);
    return Boolean(key && (!providers[key] || providers[key] === wallet));
  }
  const x = linked('x');
  const telegram = linked('telegram');
  return { version: 2, x, telegram, canHatch: x && telegram && !wallets[wallet] && !state.soulboundPetTombstones?.[owner] };
}

function reserveSocialLink(state, owner, provider, identity) {
  if (!state.players[owner] && state.arenaIdentity.wallets[ownerKey(owner)]) throw new Error('arena_wallet_already_bound');
  const key = checkSocialLink(state, owner, provider, identity);
  if (state.players[owner]) state.arenaIdentity.providers[key] = ownerKey(owner);
}

function enroll(state, owner, player) {
  const { wallets, providers, origins, pending } = state.arenaIdentity;
  const wallet = ownerKey(owner);
  if (wallets[wallet] || state.soulboundPetTombstones?.[owner]) throw new Error('arena_wallet_already_bound');
  const keys = PROVIDERS.map(provider => {
    const identity = player.social?.identities?.[provider];
    if (!socialKey(provider, identity)) throw new Error('arena_passport_required');
    return checkSocialLink(state, owner, provider, identity);
  });
  const birth = hatchRoll(player.pet.genesisId);
  if (origins[birth.genesisId]) throw new Error('arena_genesis_collision');
  player.arenaBirth = { ...birth, selection: 'random', locked: true };
  for (const key of keys) providers[key] = wallet;
  wallets[wallet] = birth.genesisId;
  origins[birth.genesisId] = wallet;
  delete pending[owner];
}

function snapshot(state, owner) {
  const player = state.players[owner];
  if (!player) return null;
  const { wallets, origins, providers } = state.arenaIdentity;
  const wallet = ownerKey(owner);
  const genesisId = player.pet.genesisId;
  // Keep old NFT and gameplay reads available for disputed or incomplete
  // legacy records. No grant is made until the operator reconciles the data.
  if (!validGenesis(genesisId) || wallets[wallet] !== genesisId || origins[genesisId] !== wallet) return null;
  const roll = checkRoll(genesisId, player.arenaBirth);
  const identityVerified = player.walletVerified === true && player.ownerAddress === owner && PROVIDERS.every(provider => {
    const key = socialKey(provider, player.social?.identities?.[provider]);
    return key && providers[key] === wallet;
  });
  return { ...roll, identityVerified, canChoose: identityVerified && !roll.locked && player.moderation?.status !== 'SUSPENDED' };
}

function choose(state, owner, form) {
  if (!validForm(form)) throw new Error('arena_form_invalid');
  const current = snapshot(state, owner);
  if (!current?.identityVerified) throw new Error('arena_passport_required');
  if (!current.canChoose) throw new Error('arena_form_locked');
  state.players[owner].arenaBirth = { ...state.players[owner].arenaBirth, form, locked: true };
}

function requireEnrollment(state, owner) {
  const current = snapshot(state, owner);
  if (!current?.identityVerified) throw new Error('arena_passport_required');
  if (!current.locked) throw new Error('arena_form_selection_required');
  issuanceReads.add(current);
  return Object.freeze(current);
}

module.exports = { initialize, enrollment, enroll, snapshot, reserveSocialLink, choose, requireEnrollment, arenaMetadata };
