'use strict';

// Server-side review only. The caller supplies recorded reads, never a signer.
// Build the ABIs from the exact reviewed Solidity sources with Hardhat first.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Interface, TypedDataEncoder, ZeroAddress, ZeroHash, getAddress, id, keccak256 } = require('ethers');
const sharp = require('sharp');
const {
  buildPetNftMetadata, canonicalJson, CONTRACT_CHAIN_ID, gearArenaStats,
  loadPetNftCatalog, petNftState, petNftTokenId, sha256Hex,
} = require('./pet-nft');

const catalogFile = join(__dirname, '../../gear-catalog/catalogs/trait-catalog-v4.3.json');
const catalog = loadPetNftCatalog(catalogFile);
const catalogSha256 = sha256Hex(readFileSync(catalogFile));
function abi(contract) {
  const file = join(__dirname, `../../pet-contracts/artifacts/contracts/${contract}.sol/${contract}.json`);
  return new Interface(JSON.parse(readFileSync(file, 'utf8')).abi);
}
const soul = abi('AxoSoulPet');
const equipment = abi('AxoPetGear');
const stages = ['Baby', 'Kid', 'Teen', 'Grown'];
const roster = ['AXO', 'Runner', 'Cat', 'Shiba', 'Frog', 'Penguin', 'Capy', 'Bandit', 'Chad', 'Ape'];
const safe = (condition, label) => { if (!condition) throw new Error(`nft_review_${label}`); };
const positive = value => Number.isSafeInteger(value) && value > 0;
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && value !== ZeroHash;
const address = value => {
  const normalized = getAddress(value);
  safe(normalized !== ZeroAddress, 'zero_address');
  return normalized;
};
const stageFor = level => Math.min(3, Math.floor((level - 1) / 3));

function checkUri(uri) {
  safe(typeof uri === 'string' && uri.length <= 192
    && /^ipfs:\/\/(?:b[a-z2-7]{20,}|Qm[1-9A-HJ-NP-Za-km-z]{44})(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/.test(uri), 'ipfs_uri');
  return uri;
}

async function pinned(source, uri) {
  const bytes = await source.readVerifiedIpfs(checkUri(uri));
  safe(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 2 * 1024 * 1024, 'ipfs_bytes');
  return bytes;
}

async function portrait(source, character, level) {
  const { manifestBytes, deployment, imageUri } = source;
  safe(Buffer.isBuffer(manifestBytes) && manifestBytes.length <= 65536
    && sha256Hex(manifestBytes) === deployment.manifestSha256, 'manifest_hash');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  safe(manifest.schema === 'axo-hatchery-portraits/v1' && manifest.mimeType === 'image/png'
    && manifest.width === 1024 && manifest.height === 1024 && Array.isArray(manifest.portraits)
    && manifest.portraits.length === 40, 'manifest');
  const indexed = new Map();
  for (const row of manifest.portraits) {
    const { form, name, stageIndex, stage, file, rank, bytes, sha256 } = row;
    const key = `${form}:${stageIndex}`;
    safe(Number.isInteger(form) && form >= 0 && form < roster.length && name === roster[form]
      && Number.isInteger(stageIndex) && stageIndex >= 0 && stageIndex < stages.length
      && stage === stages[stageIndex] && rank === 1 + 3 * stageIndex
      && file === `0${form}-${name.toLowerCase()}-${stage.toLowerCase()}.png`
      && positive(bytes) && hash(`0x${sha256}`) && !indexed.has(key), 'portrait_entry');
    indexed.set(key, row);
  }
  const row = indexed.get(`${character.form}:${stageFor(level)}`);
  safe(row?.name === character.formName, 'portrait_identity');
  const image = await pinned(source, imageUri);
  safe(image.length === row.bytes && sha256Hex(image) === `0x${row.sha256}`, 'portrait_hash');
  const decoder = sharp(image, { limitInputPixels: 1024 * 1024, failOn: 'warning' });
  const info = await decoder.metadata();
  safe(info.format === 'png' && info.width === 1024 && info.height === 1024
    && (info.pages || 1) === 1 && (await decoder.stats()).isOpaque, 'portrait_format');
  return {
    schema: manifest.schema, manifestSha256: deployment.manifestSha256,
    sha256: `0x${row.sha256}`, stageIndex: row.stageIndex, stage: row.stage, file: row.file,
  };
}

function checkBlock(block) {
  safe(positive(block?.number) && hash(block.hash) && positive(block.timestamp), 'block');
  return { number: block.number, hash: block.hash, timestamp: block.timestamp };
}

async function canonical(reader, block) {
  const again = checkBlock(await reader.getBlock(block.number));
  safe(again.number === block.number && again.hash === block.hash && again.timestamp === block.timestamp, 'reorg');
}

async function chainAt({ reader, deployment: d }, block) {
  safe(d.chainId === CONTRACT_CHAIN_ID && (await reader.getNetwork()).chainId === BigInt(CONTRACT_CHAIN_ID), 'chain');
  const contract = address(d.contract);
  const gear = getAddress(d.gear);
  async function checkCode(to, expected) {
    const code = await reader.getCode(to, block.number);
    safe(code !== '0x' && keccak256(code) === expected, 'runtime');
  }
  await checkCode(contract, d.runtimeHash);
  const query = (to, iface) => async (method, ...args) => {
    const data = iface.encodeFunctionData(method, args);
    const raw = await reader.call({ to, data, blockTag: block.number });
    const output = iface.decodeFunctionResult(method, raw);
    return output.length === 1 ? output[0] : output;
  };
  const pet = query(contract, soul);
  const items = query(gear, equipment);
  const domain = await pet('eip712Domain');
  safe(domain.fields === '0x0f' && domain.name === 'AXO Pets' && domain.version === '1'
    && domain.chainId === BigInt(CONTRACT_CHAIN_ID) && domain.verifyingContract === contract
    && domain.extensions.length === 0, 'domain');
  safe(await pet('owner') === address(d.controller) && await pet('stateSigner') === address(d.stateSigner)
    && await pet('gearContract') === gear && await pet('MAX_LEVEL') === 10n, 'configuration');
  if (gear !== ZeroAddress) {
    await checkCode(gear, d.gearRuntimeHash);
    safe(await items('petContract') === contract, 'gear_contract');
  }
  return { contract, gear, pet, items };
}

async function readIdentity(chain, wallet, tokenId, genesisHash, minted) {
  const { pet } = chain;
  safe(await pet('walletEverMinted', wallet) === minted
    && await pet('genesisEverMinted', genesisHash) === minted
    && await pet('petOfWallet', wallet) === (minted ? BigInt(tokenId) : 0n)
    && await pet('balanceOf', wallet) === (minted ? 1n : 0n), 'ownership');
  if (!minted) return null;
  safe(await pet('ownerOf', tokenId) === wallet && await pet('locked', tokenId) === true, 'lock');
  return pet('petState', tokenId);
}

async function readGear({ gear, items }, tokenId, revision, level) {
  const result = { loadout: {}, gear: [] };
  if (gear === ZeroAddress) {
    safe(revision === 0, 'gear_missing');
    return result;
  }
  safe(await items('loadoutRevision', tokenId) === BigInt(revision), 'gear_revision');
  const slots = await items('loadout', tokenId);
  safe(slots.length === catalog.gearSlots.length, 'gear_slots');
  for (const [index, raw] of slots.entries()) {
    if (raw === 0n) continue;
    const slot = catalog.gearSlots[index];
    const item = catalog.launchGear.find(entry => BigInt(entry.id) === raw && entry.slot === slot.key);
    safe(level === 10 && revision > 0 && item, 'gear_unknown');
    const onchain = await items('gearArenaStats', raw);
    const named = Object.values(gearArenaStats(item));
    safe(onchain.length === named.length && onchain.every((value, i) => value === BigInt(named[i])), 'gear_stats');
    result.gear.push({ ...item, slotLabel: slot.label });
    result.loadout[slot.key] = item.id;
  }
  return result;
}

function immutable(state) {
  return {
    lineage: state.lineage.id, originEnvironment: state.originEnvironment.id,
    aura: state.aura.id, gill: state.gillCrest.id, eye: state.eyeLens.id,
    marking: state.bodyMarking.id, sigil: state.birthSigil.id, constellation: state.constellation.id,
  };
}

function compareState(onchain, state, expected) {
  safe(onchain.genesisHash === state.genesisHash && onchain.dnaHash === state.dnaHash
    && onchain.stateHash === expected.stateHash, 'state_hash');
  const numeric = {
    ...immutable(state), revision: expected.metadataRevision, gearRevision: expected.gearRevision,
    level: expected.level, activeEnvironment: expected.activeEnvironment, specialization: expected.specialization,
  };
  safe(Object.entries(numeric).every(([key, value]) => Number.isSafeInteger(value)
    && onchain[key] === BigInt(value)), 'pet_state');
}

async function previousMetadata(source, chain, nft, state, character) {
  safe(nft.contractAddress && address(nft.contractAddress) === chain.contract
    && nft.genesisHash === state.genesisHash && nft.tokenId === state.tokenId && nft.dnaHash === state.dnaHash
    && await chain.pet('tokenURI', state.tokenId) === nft.metadataUri, 'receipt_identity');
  const previous = JSON.parse((await pinned(source, nft.metadataUri)).toString('utf8'));
  const props = previous.properties;
  safe(previous.image === checkUri(nft.imageUri)
    && props?.chainId === CONTRACT_CHAIN_ID && props.genesisId === state.genesisId && props.soulbound === true
    && props.genesisHash === nft.genesisHash && props.dnaHash === nft.dnaHash && props.stateHash === nft.stateHash
    && props.metadataRevision === nft.metadataRevision && props.growth?.level === nft.level, 'prior_metadata');
  if (Object.hasOwn(props, 'arena')) {
    const old = props.arena;
    safe(['version', 'genesisId', 'form', 'trait', 'passive', 'styleRoll', 'selection', 'locked']
      .every(key => old?.[key] === character[key]), 'prior_character');
    if (old.portrait) safe(old.portrait.stageIndex === stageFor(nft.level), 'prior_stage');
  }
  return previous;
}

async function prepare(source, chain, block) {
  const { engine, deployment, imageUri } = source;
  safe(deployment.catalogSha256 === catalogSha256 && hash(deployment.v4ManifestSha256), 'catalog');
  const wallet = address(source.wallet);
  const snapshot = engine.snapshot(wallet);
  const arena = engine.arenaForNft(wallet);
  const { pet } = snapshot;
  const nft = pet?.nft;
  safe(snapshot.hatched === true && address(snapshot.player.ownerAddress) === wallet
    && address(nft.ownerAddress) === wallet && nft.chainId === CONTRACT_CHAIN_ID
    && pet.genesisId === arena.genesisId && canonicalJson(pet.arena) === canonicalJson(arena), 'passport');
  safe(Number.isSafeInteger(pet.xp) && pet.xp >= 0
    && catalog.growthStages.filter(entry => entry.minimumXp <= pet.xp).at(-1)?.level === pet.level, 'progress');
  const minted = nft.status === 'MINTED_SOULBOUND';
  safe(minted || (nft.status === 'OFFCHAIN_WALLET_BOUND' && nft.tokenId === null
    && nft.contractAddress === null && !nft.metadataRevision && !nft.transactionHash), 'hatch_status');
  safe(await chain.pet('paused') === false && (minted || await chain.pet('mintingActive')), 'paused');
  const tokenId = petNftTokenId(pet.genesisId);
  const onchain = await readIdentity(chain, wallet, tokenId, id(pet.genesisId), minted);
  const gearRevision = minted ? Number(onchain.gearRevision) : 0;
  if (minted) {
    safe(positive(nft.level) && pet.level >= nft.level && positive(nft.metadataRevision)
      && Number.isSafeInteger(nft.metadataRevision + 1) && Number.isSafeInteger(gearRevision)
      && Number.isSafeInteger(nft.gearRevision) && nft.gearRevision >= 0 && gearRevision >= nft.gearRevision
      && getAddress(nft.gearContractAddress || ZeroAddress) === chain.gear, 'revision');
  }
  // Existing signed receipt validation only accepts one level of growth per revision.
  const level = minted ? Math.min(nft.level + 1, pet.level) : pet.level;
  const { gear, loadout } = await readGear(chain, tokenId, gearRevision, minted ? nft.level : level);
  const state = petNftState({ ...pet, level }, {
    catalog, loadout, gearRevision, metadataRevision: minted ? nft.metadataRevision + 1 : 1,
    activeEnvironment: minted ? nft.activeEnvironment : null,
  });
  const metadata = buildPetNftMetadata({
    pet, state, arena, gear, imageUri: checkUri(imageUri), previousMetadataUri: minted ? nft.metadataUri : null,
    artReleaseManifestSha256: deployment.v4ManifestSha256,
  });
  const character = metadata.properties.arena;
  character.portrait = await portrait(source, character, level);
  metadata.attributes.push({ trait_type: 'Arena Stage', value: character.portrait.stage });
  if (minted) {
    compareState(onchain, state, { ...nft, gearRevision });
    const old = await previousMetadata(source, chain, nft, state, character);
    safe(old.image !== imageUri || old.properties.arena?.portrait?.manifestSha256 !== deployment.manifestSha256
      || nft.level !== level || nft.gearRevision !== gearRevision || nft.specialization !== state.specialization.id
      || old.name !== metadata.name, 'already_current');
  }
  const metadataJson = canonicalJson(JSON.parse(JSON.stringify(metadata)));
  const review = {
    mode: 'OFFLINE_REVIEW_ONLY', operation: minted ? 'updatePet' : 'mintWithVoucher',
    block, wallet, chainId: CONTRACT_CHAIN_ID, contract: chain.contract,
    metadataJson, metadataSha256: sha256Hex(metadataJson), imageUri, portrait: character.portrait,
    metadataRevision: state.metadataRevision, gearRevision, level, hatcheryLevel: pet.level,
  };
  return { review, state, nft };
}

async function proposal(source, block, prepareOnly) {
  const chain = await chainAt(source, block);
  const { review, state, nft } = await prepare(source, chain, block);
  if (prepareOnly) {
    await canonical(source.reader, block);
    return { review };
  }
  const { metadataUri, deployment, nonce } = source;
  safe(sha256Hex(await pinned(source, metadataUri)) === review.metadataSha256, 'metadata_pin');
  const mint = review.operation === 'mintWithVoucher';
  const type = mint ? 'MintVoucher' : 'PetUpdate';
  const components = soul.getFunction(review.operation).inputs[0].components;
  const types = { [type]: components.map(({ name, type }) => ({ name, type })) };
  const expectedType = TypedDataEncoder.from(types).encodeType(type);
  safe(await chain.pet(mint ? 'MINT_VOUCHER_TYPEHASH' : 'PET_UPDATE_TYPEHASH') === id(expectedType), 'type_hash');
  safe(positive(deployment.ttlSeconds) && positive(block.timestamp + deployment.ttlSeconds), 'deadline');
  const domain = { name: 'AXO Pets', version: '1', chainId: CONTRACT_CHAIN_ID, verifyingContract: chain.contract };
  const common = {
    tokenId: state.tokenId, stateHash: state.stateHash, deadline: block.timestamp + deployment.ttlSeconds,
    level: review.level, specialization: state.specialization.id, metadataHash: id(metadataUri),
  };
  let message;
  if (mint) {
    safe(typeof nonce === 'string' && /^(?:0|[1-9]\d{0,19})$/.test(nonce) && BigInt(nonce) < 2n ** 64n, 'nonce');
    const { originEnvironment, ...traits } = immutable(state);
    message = {
      ...common, ...traits, recipient: review.wallet, genesisHash: state.genesisHash,
      dnaHash: state.dnaHash, nonce, environment: originEnvironment,
    };
  } else {
    message = { ...common, revision: state.metadataRevision, gearRevision: state.gearRevision, activeEnvironment: state.activeEnvironment.id };
  }
  const digest = TypedDataEncoder.hash(domain, types, message);
  if (mint) safe(await chain.pet('usedMintAuthorization', digest) === false, 'already_used');
  await canonical(source.reader, block);
  return {
    review: { ...review, metadataUri, unsigned: { domain, types, primaryType: type, message, digest } },
    state, previousLevel: nft.level,
  };
}

function ageSeconds(source, block) {
  const age = Math.floor(Date.now() / 1000) - block.timestamp;
  safe(positive(source.deployment.maxAgeSeconds) && age >= 0 && age <= source.deployment.maxAgeSeconds, 'stale_block');
  return age;
}

async function planPetNft(source, phase = 'prepare') {
  safe(['prepare', 'plan'].includes(phase), 'phase');
  const block = checkBlock(await source.reader.getBlock('latest'));
  const { review } = await proposal(source, block, phase === 'prepare');
  const age = ageSeconds(source, block);
  safe(phase === 'prepare' || age < source.deployment.ttlSeconds, 'stale_block');
  return review;
}

function verifyEvents(logs, review, state, previousLevel) {
  const relevant = logs.filter(log => getAddress(log.address) === review.contract);
  function expect(event, values) {
    const expected = soul.encodeEventLog(soul.getEvent(event), values);
    const matches = relevant.filter(log => log.topics[0] === expected.topics[0]);
    safe(matches.length === 1 && !matches[0].removed && matches[0].data === expected.data
      && matches[0].topics.join() === expected.topics.join(), 'event_' + event);
  }
  const { tokenId, stateHash, metadataRevision } = state;
  expect('MetadataUpdate', [tokenId]);
  if (review.operation === 'mintWithVoucher') {
    expect('Transfer', [ZeroAddress, review.wallet, tokenId]);
    expect('Locked', [tokenId]);
    expect('PetMinted', [review.wallet, tokenId, state.genesisHash, state.dnaHash, state.lineage.id, review.level, stateHash]);
  } else {
    expect('PetTraitsUpdated', [tokenId, state.activeEnvironment.id, state.specialization.id, metadataRevision, stateHash]);
    if (previousLevel !== review.level) expect('PetGrowthUpdated', [tokenId, previousLevel, review.level, metadataRevision, stateHash]);
  }
}

// Rebuild from the pre-operation block. Never accept a caller's pasted
// payload or an explorer's success label as a receipt. No ledger writes.
async function confirmPetNft(source) {
  const { reader, deployment, transactionHash: txHash, approvedDigest } = source;
  safe(hash(txHash) && hash(approvedDigest), 'confirmation_input');
  const before = checkBlock(source.plannedBlock);
  const { review, state, previousLevel } = await proposal(source, before, false);
  safe(review.unsigned.digest === approvedDigest, 'approval_changed');
  const receipt = await reader.getTransactionReceipt(txHash);
  const tx = await reader.getTransaction(txHash);
  safe(receipt?.status === 1 && receipt.hash === txHash && tx?.hash === txHash
    && tx.chainId === BigInt(CONTRACT_CHAIN_ID) && tx.value === 0n && receipt.blockNumber > before.number
    && receipt.blockNumber === tx.blockNumber && receipt.blockHash === tx.blockHash
    && address(tx.from) === review.wallet && address(receipt.from) === review.wallet
    && address(tx.to) === review.contract && address(receipt.to) === review.contract, 'transaction');
  const confirmed = checkBlock(await reader.getBlock(receipt.blockNumber));
  const head = checkBlock(await reader.getBlock('latest'));
  safe(confirmed.number === receipt.blockNumber && confirmed.hash === receipt.blockHash
    && confirmed.timestamp >= before.timestamp && confirmed.timestamp <= review.unsigned.message.deadline
    && head.timestamp >= confirmed.timestamp && (head.number !== confirmed.number || head.hash === confirmed.hash)
    && positive(deployment.confirmations) && head.number - confirmed.number + 1 >= deployment.confirmations, 'finality');
  const decoded = soul.decodeFunctionData(review.operation, tx.data);
  const expected = soul.encodeFunctionData(review.operation, [review.unsigned.message, review.metadataUri, decoded[2]]);
  safe(decoded[2] !== '0x' && expected === tx.data, 'calldata');
  verifyEvents(receipt.logs, review, state, previousLevel);
  const result = {
    contractAddress: review.contract, tokenId: state.tokenId, genesisHash: state.genesisHash, dnaHash: state.dnaHash,
    stateHash: state.stateHash, metadataUri: review.metadataUri, imageUri: review.imageUri,
    level: review.level, activeEnvironment: state.activeEnvironment.id, specialization: state.specialization.id,
    metadataRevision: state.metadataRevision, gearRevision: state.gearRevision, visualRevision: state.visual.visualRevision,
    layerAssetIds: state.visual.layers.map(layer => layer.assetId), transactionHash: txHash, blockNumber: confirmed.number,
    confirmedAt: new Date(confirmed.timestamp * 1000).toISOString(),
  };
  for (const block of confirmed.number === head.number ? [confirmed] : [confirmed, head]) {
    const chain = await chainAt(source, block);
    result.gearContractAddress = chain.gear === ZeroAddress ? null : chain.gear;
    const onchain = await readIdentity(chain, review.wallet, state.tokenId, state.genesisHash, true);
    compareState(onchain, state, result);
    safe(await chain.pet('tokenURI', state.tokenId) === review.metadataUri, 'token_uri');
    if (review.operation === 'mintWithVoucher') safe(await chain.pet('usedMintAuthorization', approvedDigest), 'authorization');
    const { loadout } = await readGear(chain, state.tokenId, state.gearRevision, review.level);
    safe(Object.entries(state.loadout).every(([slot, value]) => (loadout[slot] || 0) === value), 'loadout');
    await canonical(reader, block);
  }
  await canonical(reader, confirmed);
  ageSeconds(source, head);
  return {
    mode: 'OFFLINE_REVIEW_ONLY', operation: review.operation, wallet: review.wallet, approvedDigest,
    receiptCandidate: result, blockHash: confirmed.hash, confirmations: head.number - confirmed.number + 1,
  };
}

module.exports = { planPetNft, confirmPetNft };
