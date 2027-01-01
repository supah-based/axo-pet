'use strict';

// Server composition only. The session port must validate the signed session
// itself. Neither a request body nor an Arena character DTO grants access.
function createPassportArenaAuth({ authenticate, hatchery, resolve }) {
  if (typeof authenticate !== 'function' || typeof hatchery?.requirePetAccess !== 'function'
    || typeof resolve !== 'function') throw new Error('arena_passport_ports_required');
  return async request => {
    const readOwner = async () => {
      const session = await authenticate(request);
      if (session?.verified !== true || !/^0x[0-9a-f]{40}$/i.test(session.address)) throw new Error('wallet_session_required');
      return session.address.toLowerCase();
    };
    const owner = await readOwner();
    const before = hatchery.requirePetAccess(owner);
    if (before?.identityVerified !== true || before.ownerAddress !== owner) throw new Error('arena_passport_required');
    const actor = await resolve(request, owner);
    // Verified equipment, wallet or social links can change during an RPC read.
    if (await readOwner() !== owner) throw new Error('wallet_session_changed');
    const after = hatchery.requirePetAccess(owner);
    if (after?.identityVerified !== true || after.ownerAddress !== owner
      || !actor?.pet?.genesisId || actor.pet.genesisId !== before.genesisId
      || actor.pet.genesisId !== after.genesisId) throw new Error('arena_pet_changed');
    return actor;
  };
}

module.exports = { createPassportArenaAuth };
