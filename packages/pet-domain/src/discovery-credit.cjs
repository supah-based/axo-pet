'use strict';

// Read the exact discovery entry after the normal Hatchery save. Never infer
// epoch credit from a provisional Pet award or a change to the total balance.
function discoveryCredit(entries, { owner, address, contributionId, epochId, provisional, baseXp }) {
  const subject = { chainId: 4663, address };
  if (!/^0x[0-9a-f]{40}$/i.test(address) || !contributionId || !owner
    || !Number.isSafeInteger(provisional) || provisional < 0) return {};
  const identity = { contract: subject, petXpAwarded: provisional };
  if (!Array.isArray(entries) || !/^AXO-\d{4}-W\d{2}$/.test(epochId)) return identity;
  const rows = entries.filter(row => row?.sourceId === contributionId && row?.playerId === owner
    && row.reasonCode === 'CONTRACT_DISCOVERY');
  if (!rows.length && baseXp === 0) return { ...identity, epochXpAwarded: 0 };
  if (rows.length !== 1 || rows[0].displayEpochId !== epochId || rows[0].amount !== baseXp
    || !Number.isSafeInteger(baseXp) || baseXp <= 0 || baseXp > provisional) return identity;
  return { ...identity, epochXpAwarded: baseXp };
}
module.exports = { discoveryCredit };
