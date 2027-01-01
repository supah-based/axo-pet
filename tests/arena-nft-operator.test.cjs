'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { Interface, ZeroAddress, ZeroHash, id, keccak256 } = require('ethers');
const sharp = require('sharp');
const { planPetNft, confirmPetNft } = require('../packages/pet-domain/src/arena-nft-operator');
const { sha256Hex, buildPetNftMetadata, petNftState } = require('../packages/pet-domain/src/pet-nft');
const identity = require('../packages/pet-domain/src/arena-identity');
const catalogPath = require.resolve('../packages/gear-catalog/catalogs/trait-catalog-v4.3.json');
const catalog = require(catalogPath);
const abi = new Interface(require('../packages/pet-contracts/artifacts/contracts/AxoSoulPet.sol/AxoSoulPet.json').abi);
const wallet = `0x${'1'.repeat(40)}`;
const contract = `0x${'2'.repeat(40)}`;
const controller = `0x${'3'.repeat(40)}`;
const stateSigner = `0x${'4'.repeat(40)}`;
const metadataUri = `ipfs://b${'a'.repeat(58)}`;
const priorUri = `ipfs://b${'b'.repeat(58)}`;
const imageUri = `ipfs://b${'c'.repeat(58)}`;
const oldImage = `ipfs://b${'d'.repeat(58)}`;
const transactionHash = id('fixture');
const now = Math.floor(Date.now() / 1000) - 30;
const block = number => ({ number, hash: id(`block ${number}`), timestamp: now + number - 100 });
const names = ['AXO', 'Runner', 'Cat', 'Shiba', 'Frog', 'Penguin', 'Capy', 'Bandit', 'Chad', 'Ape'];
const stages = ['Baby', 'Kid', 'Teen', 'Grown'];
const png = sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#667711' } }).png().toBuffer();

function petState(state) {
  return {
    genesisHash: state.genesisHash, dnaHash: state.dnaHash, stateHash: state.stateHash,
    revision: state.metadataRevision, gearRevision: 0, lineage: state.lineage.id, level: state.growth.level,
    activeEnvironment: state.activeEnvironment.id, originEnvironment: state.originEnvironment.id,
    aura: state.aura.id, gill: state.gillCrest.id, eye: state.eyeLens.id, marking: state.bodyMarking.id,
    sigil: state.birthSigil.id, constellation: state.constellation.id, specialization: state.specialization.id,
  };
}

async function fixture({ level = 4, priorLevel = null, arenaBefore = false } = {}) {
  const genesisId = 'AXO-0000000009';
  const pet = {
    name: 'Little AXO', level, xp: catalog.growthStages[level - 1].minimumXp, genesisId,
    appearanceSeed: '1234567890abcdef', lineageId: 'emerald_sprout',
    nft: { chainId: 4663, ownerAddress: wallet, status: 'OFFCHAIN_WALLET_BOUND', tokenId: null, contractAddress: null },
  };
  const proof = providerUserId => ({ providerUserId, verification: 'PLATFORM_VERIFIED', verifiedAt: new Date().toISOString() });
  const player = { ownerAddress: wallet, walletVerified: true, social: { identities: { x: proof('81'), telegram: proof('82') } }, pet };
  const store = identity.initialize({ players: {} });
  identity.enroll(store, wallet, player);
  store.players[wallet] = player;
  const engine = {
    arenaForNft: owner => identity.requireEnrollment(store, owner),
    snapshot: owner => ({ hatched: true, player: { ownerAddress: wallet }, pet: { ...pet, arena: identity.snapshot(store, owner) } }),
  };
  const pre = priorLevel && petNftState({ ...pet, level: priorLevel }, { catalog });
  const post = petNftState({ ...pet, level: pre ? Math.min(priorLevel + 1, level) : level }, { catalog, metadataRevision: pre ? 2 : 1 });
  const image = await png;
  const manifest = {
    schema: 'axo-hatchery-portraits/v1', width: 1024, height: 1024, mimeType: 'image/png',
    portraits: names.flatMap((name, form) => stages.map((stage, stageIndex) => ({
      name, form, stage, stageIndex, rank: 1 + 3 * stageIndex, bytes: image.length, sha256: sha256Hex(image).slice(2),
      file: `0${form}-${name.toLowerCase()}-${stage.toLowerCase()}.png`,
    }))),
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const pins = { [imageUri]: image };
  if (pre) {
    Object.assign(pet.nft, {
      status: 'MINTED_SOULBOUND', metadataRevision: 1, tokenId: pre.tokenId, contractAddress: contract,
      genesisHash: pre.genesisHash, stateHash: pre.stateHash, dnaHash: pre.dnaHash, level: priorLevel, gearRevision: 0,
      activeEnvironment: pre.activeEnvironment.id, specialization: pre.specialization.id, metadataUri: priorUri, imageUri: oldImage,
    });
    pins[priorUri] = Buffer.from(JSON.stringify(buildPetNftMetadata({
      pet, state: pre, imageUri: oldImage, arena: arenaBefore ? engine.arenaForNft(wallet) : null,
    })));
  }
  const deployment = {
    chainId: 4663, contract, controller, stateSigner, gear: ZeroAddress,
    runtimeHash: keccak256('0x6011'), catalogSha256: sha256Hex(readFileSync(catalogPath)),
    manifestSha256: sha256Hex(manifestBytes), v4ManifestSha256: id('old'), ttlSeconds: 240, maxAgeSeconds: 180, confirmations: 3,
  };
  const chain = { head: 100, overrides: {} };
  const reader = {
    getNetwork: () => ({ chainId: 4663n }), getCode: () => '0x6011',
    getBlock: number => block(number === 'latest' ? chain.head : number),
    getTransactionReceipt: () => chain.receipt, getTransaction: () => chain.tx,
    call({ to, data, blockTag }) {
      assert.equal(to, contract);
      const { name, args } = abi.parseTransaction({ data });
      const state = blockTag >= 101 ? post : pre;
      const outputs = {
        eip712Domain: ['0x0f', 'AXO Pets', '1', 4663, contract, ZeroHash, []],
        owner: [controller], stateSigner: [stateSigner], gearContract: [ZeroAddress], MAX_LEVEL: [10],
        paused: [false], mintingActive: [!pre], walletEverMinted: [!!state], balanceOf: [state ? 1 : 0],
        genesisEverMinted: [!!state], petOfWallet: [state ? state.tokenId : 0], ownerOf: [wallet], locked: [true],
        petState: [state && petState(state)], tokenURI: [blockTag >= 101 ? metadataUri : priorUri],
        usedMintAuthorization: [blockTag >= 101],
        MINT_VOUCHER_TYPEHASH: [id('MintVoucher(address recipient,uint256 tokenId,bytes32 genesisHash,bytes32 dnaHash,bytes32 stateHash,uint64 nonce,uint64 deadline,uint8 lineage,uint8 level,uint8 environment,uint8 aura,uint8 gill,uint8 eye,uint8 marking,uint8 sigil,uint8 constellation,uint8 specialization,bytes32 metadataHash)')],
        PET_UPDATE_TYPEHASH: [id('PetUpdate(uint256 tokenId,bytes32 stateHash,uint64 revision,uint64 gearRevision,uint64 deadline,uint8 level,uint8 activeEnvironment,uint8 specialization,bytes32 metadataHash)')],
      };
      if (name === 'petState' || name === 'ownerOf') assert.equal(args[0], BigInt(post.tokenId));
      return abi.encodeFunctionResult(name, chain.overrides[name] || outputs[name]);
    },
  };
  const source = { engine, reader, deployment, manifestBytes, wallet, imageUri, metadataUri, nonce: '0', readVerifiedIpfs: uri => pins[uri] };
  async function plan() {
    const prepared = await planPetNft(source);
    pins[metadataUri] = Buffer.from(prepared.metadataJson);
    const review = await planPetNft(source, 'plan');
    const event = (name, args) => ({ address: contract, ...abi.encodeEventLog(abi.getEvent(name), args) });
    const logs = [event('MetadataUpdate', [post.tokenId])];
    if (pre) {
      logs.push(event('PetTraitsUpdated', [post.tokenId, post.activeEnvironment.id, post.specialization.id, 2, post.stateHash]));
      if (priorLevel !== review.level) logs.push(event('PetGrowthUpdated', [post.tokenId, priorLevel, review.level, 2, post.stateHash]));
    } else {
      logs.push(event('Transfer', [ZeroAddress, wallet, post.tokenId]), event('Locked', [post.tokenId]),
        event('PetMinted', [wallet, post.tokenId, post.genesisHash, post.dnaHash, post.lineage.id, level, post.stateHash]));
    }
    const tx = { hash: transactionHash, blockNumber: 101, blockHash: block(101).hash, from: wallet, to: contract };
    chain.tx = { ...tx, chainId: 4663n, value: 0n, data: abi.encodeFunctionData(review.operation, [review.unsigned.message, metadataUri, '0x1234']) };
    chain.receipt = { ...tx, logs, status: 1 };
    chain.head = 103;
    Object.assign(source, { plannedBlock: review.block, approvedDigest: review.unsigned.digest, transactionHash });
    return review;
  }
  return { source, plan, chain, pins, post, pre, pet, manifest };
}

test('actual ABI round trips an unsigned Ape hatch and verifies a receipt without writing', async () => {
  const { source, plan, post, pet } = await fixture();
  const review = await plan();
  assert.equal(review.operation, 'mintWithVoucher');
  assert.equal(review.unsigned.message.metadataHash, id(metadataUri));
  assert.equal(review.unsigned.message.environment, post.originEnvironment.id);
  assert.equal(review.portrait.file, '09-ape-kid.png');
  assert.equal(review.unsigned.message.tokenId, post.tokenId);
  const metadata = JSON.parse(review.metadataJson);
  assert.equal(metadata.image, imageUri);
  assert.equal(metadata.properties.arena.formName, 'Ape');
  assert.equal(metadata.properties.arena.portrait.manifestSha256, source.deployment.manifestSha256);
  assert.equal(review.metadataJson.includes(wallet), false);
  const evidence = await confirmPetNft(source);
  assert.equal(evidence.receiptCandidate.transactionHash, transactionHash);
  assert.equal(evidence.receiptCandidate.layerAssetIds.length, 8);
  assert.equal(evidence.confirmations, 3);
  assert.equal(pet.nft.status, 'OFFCHAIN_WALLET_BOUND');
});

test('legacy art can migrate at the same level, future growth advances one step per confirmed revision', async () => {
  for (const [priorLevel, level, target, stage] of [[1, 1, 1, 'Baby'], [3, 10, 4, 'Kid'], [6, 8, 7, 'Teen'], [9, 10, 10, 'Grown']]) {
    const { source, plan, pre } = await fixture({ priorLevel, level, arenaBefore: priorLevel > 1 });
    const review = await plan();
    assert.equal(review.operation, 'updatePet');
    assert.equal(review.level, target);
    assert.equal(review.portrait.stage, stage);
    assert.equal(review.unsigned.message.revision, 2);
    assert.equal(review.unsigned.message.gearRevision, 0);
    const metadata = JSON.parse(review.metadataJson);
    assert.equal(metadata.properties.previousMetadataUri, priorUri);
    assert.equal(metadata.properties.dnaHash, pre.dnaHash);
    assert.equal((await confirmPetNft(source)).receiptCandidate.metadataRevision, 2);
  }
});

test('wrong chain, owner, signer, runtime, stale reads and missing or contradictory identity halt before planning', async () => {
  for (const [label, change] of [
    ['chain', f => { f.source.reader.getNetwork = () => ({ chainId: 1n }); }],
    ['configuration', f => { f.chain.overrides.owner = [wallet]; }],
    ['configuration', f => { f.chain.overrides.stateSigner = [controller]; }],
    ['runtime', f => { f.source.reader.getCode = () => '0x'; }],
    ['stale_block', f => { f.source.deployment.maxAgeSeconds = 1; }],
    ['paused', f => { f.chain.overrides.mintingActive = [false]; }],
    ['passport', f => { f.pet.nft.ownerAddress = controller; }],
    ['ownership', f => { f.chain.overrides.walletEverMinted = [true]; }],
    ['ownership', f => { f.chain.overrides.genesisEverMinted = [true]; }],
    ['progress', f => { f.pet.level = 8; }],
    ['catalog', f => { f.source.deployment.catalogSha256 = ZeroHash; }],
    ['manifest_hash', f => { f.source.deployment.manifestSha256 = ZeroHash; }],
    ['portrait_entry', f => {
      f.manifest.portraits[0] = f.manifest.portraits[1];
      f.source.manifestBytes = Buffer.from(JSON.stringify(f.manifest));
      f.source.deployment.manifestSha256 = sha256Hex(f.source.manifestBytes);
    }],
    ['portrait_hash', f => { f.pins[imageUri] = Buffer.from('not the assigned artwork'); }],
  ]) {
    const f = await fixture();
    change(f);
    await assert.rejects(planPetNft(f.source), new RegExp(`nft_review_${label}`));
  }
  const f = await fixture();
  f.source.engine.arenaForNft = () => ({ ...f.source.engine.snapshot(wallet).pet.arena });
  await assert.rejects(planPetNft(f.source), /arena_enrollment_untrusted/);
});

test('missing pins, another fighter, stale ownership, immutable traits and revision mismatches cannot change a minted NFT', async () => {
  for (const [label, change] of [
    ['lock', f => { f.chain.overrides.locked = [false]; }],
    ['lock', f => { f.chain.overrides.ownerOf = [controller]; }],
    ['pet_state', f => { f.chain.overrides.petState = [{ ...petState(f.pre), revision: 3 }]; }],
    ['pet_state', f => { f.chain.overrides.petState = [{ ...petState(f.pre), lineage: 2 }]; }],
    ['state_hash', f => { f.chain.overrides.petState = [{ ...petState(f.pre), dnaHash: id('foreign') }]; }],
    ['gear_missing', f => { f.chain.overrides.petState = [{ ...petState(f.pre), gearRevision: 1 }]; }],
    ['receipt_identity', f => { f.chain.overrides.tokenURI = [metadataUri]; }],
    ['prior_character', f => {
      const prior = JSON.parse(f.pins[priorUri].toString());
      prior.properties.arena.trait = 7;
      f.pins[priorUri] = Buffer.from(JSON.stringify(prior));
    }],
  ]) {
    const f = await fixture({ priorLevel: 3, arenaBefore: true });
    change(f);
    await assert.rejects(planPetNft(f.source), new RegExp(`nft_review_${label}`));
  }
  const f = await fixture();
  await assert.rejects(planPetNft(f.source, 'plan'), /ipfs_bytes/);
  f.pins[metadataUri] = Buffer.from('wrong metadata');
  await assert.rejects(planPetNft(f.source, 'plan'), /metadata_pin/);
});

test('rejects mismatched calldata, sender, logs, status, reorgs and unfinalized or incomplete post-state', async () => {
  const { source, chain, pins } = await fixture();
  pins[metadataUri] = Buffer.from((await planPetNft(source)).metadataJson);
  const review = await planPetNft(source, 'plan');
  chain.overrides.MINT_VOUCHER_TYPEHASH = [ZeroHash];
  await assert.rejects(planPetNft(source, 'plan'), /type_hash/);
  delete chain.overrides.MINT_VOUCHER_TYPEHASH;
  chain.overrides.usedMintAuthorization = [true];
  await assert.rejects(planPetNft(source, 'plan'), /already_used/);
  for (const [label, change] of [
    ['approval_changed', f => { f.source.approvedDigest = id('other'); }],
    ['transaction', f => { f.chain.tx.from = controller; }],
    ['transaction', f => { f.chain.receipt.status = 0; }],
    ['finality', f => { f.chain.head = 102; }],
    ['finality', f => { f.chain.tx.blockHash = f.chain.receipt.blockHash = id('reorg'); }],
    ['reorg', f => { f.source.plannedBlock.hash = id('replaced'); }],
    ['event_PetMinted', f => { f.chain.receipt.logs.at(-1).address = controller; }],
    ['event_Locked', f => { f.chain.receipt.logs.push(f.chain.receipt.logs[2]); }],
    ['calldata', f => {
      f.chain.tx.data = abi.encodeFunctionData('mintWithVoucher', [review.unsigned.message, oldImage, '0x1234']);
    }],
    ['token_uri', f => { f.chain.overrides.tokenURI = [oldImage]; }],
    ['authorization', f => { f.chain.overrides.usedMintAuthorization = [false]; }],
  ]) {
    const f = await fixture();
    await f.plan();
    change(f);
    await assert.rejects(confirmPetNft(f.source), new RegExp(`nft_review_${label}`));
  }
});

test('pinned V1 gear uses the configured contract, live gear revision and exact catalogue stats', async () => {
  const { source, chain, pre } = await fixture({ priorLevel: 10, level: 10 });
  const gear = `0x${'5'.repeat(40)}`;
  const gearAbi = new Interface(require('../packages/pet-contracts/artifacts/contracts/AxoPetGear.sol/AxoPetGear.json').abi);
  const stats = require('../packages/pet-domain/src/pet-nft').gearArenaStats(catalog.launchGear[0]);
  const gearResponses = {
    petContract: [contract], loadoutRevision: [1],
    loadout: [[1001, 0, 0, 0, 0, 0, 0, 0]],
    gearArenaStats: [Object.values(stats)],
  };
  const query = source.reader.call;
  source.reader.call = request => {
    if (request.to !== gear) return query(request);
    const { name } = gearAbi.parseTransaction({ data: request.data });
    return gearAbi.encodeFunctionResult(name, gearResponses[name]);
  };
  source.deployment.gear = gear;
  source.deployment.gearRuntimeHash = source.deployment.runtimeHash;
  chain.overrides.gearContract = [gear];
  chain.overrides.petState = [{ ...petState(pre), gearRevision: 1 }];
  source.engine.snapshot(wallet).pet.nft.gearContractAddress = gear;
  const review = await planPetNft(source);
  assert.equal(review.gearRevision, 1);
  assert.equal(JSON.parse(review.metadataJson).properties.gear[0].id, 1001);
  gearResponses.gearArenaStats = [[0, 0, 0, 0, 0, 0]];
  await assert.rejects(planPetNft(source), /gear_stats/);
  gearResponses.loadoutRevision = [2];
  await assert.rejects(planPetNft(source), /gear_revision/);
});
