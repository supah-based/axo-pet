'use strict';

const { NETWORK, solanaFeed } = require('../../../packages/pet-domain/src/solana-scout.cjs');

// Integration point inside the existing authenticated /api/hatchery/feed handler,
// before any EVM-only parser. Never expose a second write endpoint or take
// the authenticated owner, chain proof, or reward amount from JSON.
function handleSolanaFeed(engine, authenticatedOwner, body) {
  const mint = solanaFeed(body);
  if (!mint) return null;
  if (!authenticatedOwner) throw new Error('wallet_session_required');
  return engine.contribute(authenticatedOwner, {
    type: 'contract_scout', taskId: 'auto_chain_project', data: NETWORK + ':' + mint,
  });
}

module.exports = { handleSolanaFeed };
