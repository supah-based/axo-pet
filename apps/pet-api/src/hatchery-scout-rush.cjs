'use strict';

// Call only from the host's signed POST /api/hatchery/scout-rush route.
// This identity is resolved by the original Hatchery wallet session middleware.
function handleScoutRush(engine, authenticatedOwner, body) {
  if (typeof authenticatedOwner !== 'string' || !/^0x[0-9a-f]{40}$/i.test(authenticatedOwner))
    throw new Error('wallet_session_required');
  return engine.submitScoutRush(authenticatedOwner, body);
}

module.exports = { handleScoutRush };
