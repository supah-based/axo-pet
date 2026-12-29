'use strict';

const { createHash, createHmac, timingSafeEqual } = require('node:crypto');

const SCOUT_RUSH_XP_REASON_CODES = Object.freeze({
  SCOUT_RUSH: Object.freeze({ category: 'validated', direction: 'CREDIT', maximumXp: 8, automated: true }),
});
const DAY_MS = 86_400_000;
const DAILY_LIMIT = 24;
const DOMAIN = 'axo-scout-rush/v1';
const fields = ['version', 'gameId', 'owner', 'finishedAt', 'correct', 'rivalCorrect', 'answered', 'rivalAnswered', 'issuedAt'];
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const receiptId = (owner, gameId) => hash([DOMAIN, owner, gameId]);
const utcDay = ms => Math.floor(ms / DAY_MS);
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const played = (answers, correct) => Number.isInteger(answers) && answers >= 2 && answers <= 3
  && Number.isInteger(correct) && correct >= 0 && correct <= answers;
const points = (correct, rivalCorrect) => 2 * correct + (correct > rivalCorrect ? 2 : 0);

function verify(key, address, body, time) {
  if (!key) throw new Error('scout_rush_unavailable');
  if (!exact(body, ['proof', 'mac']) || !exact(body.proof, fields) || !hex(body.mac))
    throw new Error('scout_rush_invalid_proof');
  const { version, gameId, owner, finishedAt, correct, rivalCorrect, answered, rivalAnswered, issuedAt } = body.proof;
  if (version !== 1 || typeof gameId !== 'string' || !/^[a-zA-Z0-9_-]{24}$/.test(gameId)
    || typeof owner !== 'string' || !/^0x[0-9a-f]{40}$/.test(owner)
    || typeof address !== 'string' || address.toLowerCase() !== owner
    || !played(answered, correct) || !played(rivalAnswered, rivalCorrect)
    || !Number.isSafeInteger(finishedAt) || !Number.isSafeInteger(issuedAt)
    || finishedAt <= 0 || issuedAt < finishedAt)
    throw new Error('scout_rush_invalid_proof');
  const message = JSON.stringify([DOMAIN, gameId, owner, finishedAt, correct, rivalCorrect, answered, rivalAnswered, issuedAt]);
  const expected = createHmac('sha256', key).update(message).digest();
  if (!timingSafeEqual(expected, Buffer.from(body.mac, 'hex'))) throw new Error('scout_rush_invalid_proof');
  if (!Number.isSafeInteger(time) || issuedAt > time + 5_000 || time - issuedAt > 90_000 || time - finishedAt >= DAY_MS)
    throw new Error('scout_rush_expired');
  return body.proof;
}

function requireOpenEpoch(state, epoch, time) {
  if (!epoch?.id || (epoch.status && epoch.status !== 'OPEN')
    || !Number.isSafeInteger(epoch.startMs) || !Number.isSafeInteger(epoch.endMs)
    || time < epoch.startMs || time >= epoch.endMs
    || state.epochResults?.[epoch.id] || state.epochSettlements?.[epoch.id])
    throw new Error('scout_rush_epoch_closed');
}

function createScoutRush({
  secret, now, requirePlayer, requireXpParticipation, epochWindow, rewardEntries, queueEpochLedgerReward, recordEvent, saveState,
}) {
  const key = hex(secret) ? Buffer.from(secret, 'hex') : null;

  function checkPlayer(player, owner) {
    if (player?.id !== owner || player.ownerAddress !== owner || player.walletVerified !== true || !player.pet?.genesisId
      || !Number.isSafeInteger(player.pet.xp) || player.pet.xp < 0) throw new Error('pet_not_hatched');
    if (player.moderation?.status === 'SUSPENDED') throw new Error('hatchery_account_suspended');
    if (player.moderation?.alphaMining?.status === 'BLOCKED') throw new Error('alpha_mining_wallet_blocked');
    if (requireXpParticipation(player)?.complete !== true) throw new Error('hatchery_crew_passport_required');
  }

  // The native epoch entries are also the replay index. Keep the whole UTC
  // finish day for quotas, even if some of those games have aged out of GET.
  function ledger(state, owner, since, replayGameId = null) {
    const rows = new Map();
    const daily = new Map();
    for (const entry of rewardEntries(state)) {
      if (entry.playerId !== owner || entry.reasonCode !== 'SCOUT_RUSH') continue;
      const finishedAt = Date.parse(entry.attributedAt);
      // An old game ID stays consumed even if a signer changes its date.
      if (finishedAt < since && (!replayGameId || !entry.sourceId?.startsWith(replayGameId + ':'))) continue;
      const match = /^([a-zA-Z0-9_-]{24}):([0-3]):([0-3]):([23]):([23])$/.exec(entry.sourceId);
      const xp = entry.amount;
      if (!match || !Number.isFinite(finishedAt) || !entry.displayEpochId || rows.has(match[1])
        || !Number.isInteger(xp) || xp < 2 || xp > 8 || xp % 2 !== 0) throw new Error('scout_rush_ledger_invalid');
      const gameId = match[1];
      const [correct, rivalCorrect, answered, rivalAnswered] = match.slice(2).map(Number);
      const day = utcDay(finishedAt);
      daily.set(day, (daily.get(day) || 0) + xp);
      if (daily.get(day) > DAILY_LIMIT || !played(answered, correct) || !played(rivalAnswered, rivalCorrect)
        || xp > points(correct, rivalCorrect)) throw new Error('scout_rush_ledger_invalid');
      rows.set(gameId, {
        sourceId: entry.sourceId,
        receipt: { version: 1, id: receiptId(owner, gameId), gameId, owner, epochId: entry.displayEpochId,
          finishedAt, correct, rivalCorrect, petXp: xp, epochXp: xp },
      });
    }
    return rows;
  }

  function capability(state, owner) {
    if (!key) return null;
    const time = now();
    const epoch = epochWindow(time);
    if (!epoch?.id || !Number.isSafeInteger(epoch.startMs) || !Number.isSafeInteger(epoch.endMs)) return null;
    let eligible = true;
    try {
      checkPlayer(state.players[owner], owner);
      requireOpenEpoch(state, epoch, time);
    } catch {
      eligible = false;
    }
    // A wallet can earn at most 12 positive receipts per UTC date.
    let rows;
    try {
      rows = ledger(state, owner, time - DAY_MS + 1);
    } catch {
      // A host ledger mismatch must not break the rest of the Hatchery.
      return null;
    }
    const receipts = Array.from(rows.values(), row => row.receipt).sort((a, b) => b.finishedAt - a.finishedAt);
    return { version: 1, eligible, epochId: epoch.id, startsAt: epoch.startMs, endsAt: epoch.endMs,
      previousEpochId: epochWindow(epoch.startMs - 1)?.id || null, receipts };
  }

  function submit(address, body) {
    const time = now();
    const { gameId, owner, finishedAt, correct, rivalCorrect, answered, rivalAnswered } = verify(key, address, body, time);
    const { state, player } = requirePlayer(owner);
    checkPlayer(player, owner);
    const sourceId = [gameId, correct, rivalCorrect, answered, rivalAnswered].join(':');
    const day = utcDay(finishedAt);
    const rows = ledger(state, owner, (utcDay(time) - 1) * DAY_MS, gameId);
    const previous = rows.get(gameId);
    if (previous) {
      if (previous.sourceId !== sourceId || previous.receipt.finishedAt !== finishedAt)
        throw new Error('scout_rush_game_conflict');
      return { receipt: previous.receipt };
    }
    const epoch = epochWindow(time);
    requireOpenEpoch(state, epoch, time);
    if (epochWindow(finishedAt).id !== epoch.id) throw new Error('scout_rush_epoch_closed');
    const earned = points(correct, rivalCorrect);
    if (!earned) throw new Error('scout_rush_no_points');
    let remaining = DAILY_LIMIT;
    for (const { receipt } of rows.values()) {
      if (utcDay(receipt.finishedAt) === day) remaining -= receipt.epochXp;
    }
    if (remaining <= 0) throw new Error('scout_rush_daily_limit');
    const amount = Math.min(earned, remaining);
    if (!Number.isSafeInteger(player.pet.xp + amount)) throw new Error('scout_rush_ledger_invalid');

    // One synchronous mutation on the existing Hatchery repository. No
    // external fetch, second wallet store or independently issued XP receipt.
    const id = receiptId(owner, gameId);
    const recordedAt = new Date(time).toISOString();
    const evidenceHash = '0x' + hash([DOMAIN, sourceId, owner, finishedAt, player.pet.genesisId, epoch.id, amount]);
    queueEpochLedgerReward(state, {
      id: 'scout-rush:' + id, player, amount, reasonCode: 'SCOUT_RUSH', evidenceHash,
      sourceHash: '0x' + id, recordedAt, attributedAt: new Date(finishedAt).toISOString(),
      sourceId, receiptId: id, receiptClass: 'SCOUT_RUSH', countsAsReceipt: false,
    });
    const row = ledger(state, owner, finishedAt).get(gameId);
    if (!row || row.sourceId !== sourceId || row.receipt.finishedAt !== finishedAt
      || row.receipt.epochId !== epoch.id || row.receipt.epochXp !== amount) throw new Error('scout_rush_ledger_invalid');
    player.pet.xp += amount;
    player.updatedAt = recordedAt;
    recordEvent(state, 'SCOUT_RUSH_REWARDED', owner, { receiptId: id, xp: amount, epochXp: amount, evidenceHash }, recordedAt);
    saveState(state);
    return { receipt: row.receipt };
  }

  return { capability, submit };
}

module.exports = { createScoutRush, SCOUT_RUSH_XP_REASON_CODES };
