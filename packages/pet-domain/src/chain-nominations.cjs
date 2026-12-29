'use strict';

const crypto = require('node:crypto');
const { NETWORK, createSolanaMintReader, solanaFeed } = require('./solana-scout.cjs');
const DAILY_LIMIT = 3;
const reason = 'MULTICHAIN_CONTRACT_DISCOVERY';
const hash = data => '0x' + crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');

function createChainNominations({
  now, solanaRpcUrl, fetchImpl, requirePlayer, requireXpParticipation, requireCanonicalAxoQuestAccess,
  normalizeAddress, subjectKey, sanitizeProjectEnrichment, xpAwarded, feedReply, queueEpochLedgerReward,
  recordEvent, saveState, snapshot, epochWindow,
}) {
  const verifyMint = createSolanaMintReader({ rpcUrl: solanaRpcUrl, fetchImpl });
  const verifying = new Set();

  function allowance(rows, owner, at) {
    return Math.max(0, DAILY_LIMIT - rows.filter(row =>
      row.ownerAddress === owner && row.submittedAt?.slice(0, 10) === at.slice(0, 10)).length);
  }

  function capability(state, owner) {
    if (!verifyMint) return null;
    return { version: 1, caipNetworkId: NETWORK, dailyLimit: DAILY_LIMIT,
      remainingToday: allowance(state.crossChainNominations || [], owner, new Date(now()).toISOString()) };
  }

  function playerFor(address, solana) {
    const actor = requirePlayer(address);
    const gate = requireXpParticipation(actor.player);
    if (solana && gate?.complete !== true) throw new Error('hatchery_crew_passport_required');
    if (actor.player.moderation?.alphaMining?.status === 'BLOCKED') throw new Error('alpha_mining_wallet_blocked');
    requireCanonicalAxoQuestAccess(actor.state, actor.player);
    return actor;
  }

  function check(actor, key) {
    const rows = actor.state.crossChainNominations || [];
    if (!Array.isArray(rows) || rows.length >= 5_000) throw new Error('cross_chain_nomination_capacity');
    if (rows.some(row => row.ownerAddress === actor.owner && row.subjectKey === key)) throw new Error('cross_chain_nomination_duplicate');
    const submittedAt = new Date(now()).toISOString();
    if (!allowance(rows, actor.owner, submittedAt)) throw new Error('cross_chain_nomination_daily_limit');
    return submittedAt;
  }

  // Both families commit synchronously against the host repository and original
  // ledger. Do not retain a state snapshot across an RPC await.
  function commit({ state, player, owner }, identity, proof, projectContext, submittedAt) {
    const nominationId = crypto.randomUUID();
    const evidenceHash = hash({
      nominationId, owner, subjectKey: identity.subjectKey, proofSource: proof.source, proof: proof.strength,
      dexscreenerStatus: projectContext?.deterministic?.dexscreener?.status || 'UNAVAILABLE', submittedAt,
    });
    const network = identity.chain === 'solana' ? { chain: 'solana' } : { chainId: identity.chainId };
    const sourceHash = hash({
      ...network, caipNetworkId: identity.caipNetworkId, address: identity.address,
      source: proof.source, proof: proof.strength,
      ...(identity.chain === 'solana' ? { slot: proof.slot, program: proof.program, decimals: proof.decimals } : {}),
    });
    const nomination = { id: nominationId, ownerAddress: owner, ...identity,
      status: 'VERIFIED_CHAIN_RESEARCH_NOMINATION', submittedAt, xpAwarded,
      petXpAwarded: xpAwarded, epochXpAwarded: xpAwarded, evidenceHash, sourceHash,
      projectContext, proof, consensusEligible: false, affectsProductionRanking: false, productionEligible: false,
      competitiveEligible: true, rewardEligibility: { eligible: true, reason, baseXp: xpAwarded } };
    state.crossChainNominations = [...(state.crossChainNominations || []), nomination];
    player.pet.xp += xpAwarded;
    player.updatedAt = submittedAt;
    player.pet.lastReply = feedReply(player.pet.xp);
    queueEpochLedgerReward(state, {
      id: `multichain-contract:${nominationId}`, player, amount: xpAwarded,
      reasonCode: reason, evidenceHash, sourceHash, recordedAt: submittedAt,
      sourceId: nominationId, receiptId: nominationId, receiptClass: reason, countsAsReceipt: true,
    });
    recordEvent(state, 'MULTICHAIN_PROJECT_NOMINATED', player.id, {
      nominationId, ...network, caipNetworkId: identity.caipNetworkId,
      subjectKey: identity.subjectKey, xp: xpAwarded, epochXp: xpAwarded, evidenceHash,
      consensusEligible: false, affectsContributorTrust: false,
      affectsProductionRanking: false, productionEligible: false,
    }, submittedAt);
    const { ownerAddress, ...publicItem } = nomination;
    const result = { nomination: publicItem, xpAwarded, petXpAwarded: xpAwarded, epochXpAwarded: xpAwarded,
      rewardEligibility: nomination.rewardEligibility };
    if (identity.chain === 'solana') result.epochId = epochWindow(Date.parse(submittedAt)).id;
    saveState(state);
    return { ...snapshot(owner), result };
  }

  async function submit(address, input, context = {}) {
    const mint = solanaFeed(input);
    if (mint) {
      if (!verifyMint) throw new Error('solana_scout_unavailable');
      const key = NETWORK + ':' + mint;
      const before = playerFor(address, true);
      check(before, key);
      const genesis = before.player.pet?.genesisId;
      if (!genesis || !Number.isSafeInteger(before.player.pet.xp) || before.player.pet.xp < 0) throw new Error('pet_not_hatched');
      if (verifying.has(before.owner) || verifying.size >= 16) throw new Error('solana_scout_busy');
      verifying.add(before.owner);
      try {
        const proof = await verifyMint(mint);
        const actor = playerFor(address, true);
        if (actor.owner !== before.owner || actor.player.pet?.genesisId !== genesis
          || !Number.isSafeInteger(actor.player.pet.xp) || actor.player.pet.xp < 0) throw new Error('solana_pet_changed');
        return commit(actor, { chain: 'solana', caipNetworkId: NETWORK, subjectKey: key, address: mint },
          proof, null, check(actor, key));
      } finally {
        verifying.delete(before.owner);
      }
    }

    // Existing EVM proof, key, and enrichment rules stay EVM-only.
    const actor = playerFor(address, false);
    if (input.type !== 'contract_scout' || input.taskId !== 'cross_chain_nomination' || input.upgradeContributionId || input.alphaCall) throw new Error('cross_chain_nomination_only');
    if (![8453, 5042, 1, 56].includes(input.chainId)) throw new Error('cross_chain_unsupported');
    const tokenAddress = normalizeAddress(input.data);
    if (!tokenAddress || input.entity || input.verdict || input.heatScore !== undefined || input.confidence !== undefined || input.evidenceUrl || input.reason || input.observedAt || input.contradiction) throw new Error('cross_chain_nomination_address_only');
    const key = subjectKey(input.chainId, tokenAddress);
    const submittedAt = check(actor, key);
    const proof = context.chainProof;
    if (!proof || proof.chainId !== input.chainId || normalizeAddress(proof.address) !== tokenAddress ||
        proof.caipNetworkId !== `eip155:${input.chainId}` || proof.subjectKey !== key || proof.codeObserved !== true ||
        !['FIVE_CHAIN_LATEST_CODE_SCAN', 'EXPLICIT_CHAIN_LATEST_CODE_CHECK'].includes(proof.source) ||
        proof.proof !== 'CODE_OBSERVED_NOT_CONTRACT_OR_FINALITY_VERIFIED') throw new Error('cross_chain_nomination_code_proof_required');
    const projectContext = context.projectContext
      ? sanitizeProjectEnrichment(context.projectContext, { chainId: input.chainId, address: tokenAddress }) : null;
    return commit(actor, { chainId: input.chainId, caipNetworkId: proof.caipNetworkId, subjectKey: key, address: tokenAddress },
      { source: proof.source, strength: proof.proof, codeObserved: true }, projectContext, submittedAt);
  }

  return { capability, submit };
}

module.exports = { createChainNominations };
