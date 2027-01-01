#!/usr/bin/env node
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const [phase, adapter, ...rest] = process.argv.slice(2);
if (!['prepare', 'plan', 'confirm'].includes(phase) || !adapter || !isAbsolute(adapter) || rest.length) {
  console.error('Offline, read-only review. node scripts/plan-pet-nft.mjs prepare|plan|confirm <absolute path to trusted local host module>');
  process.exitCode = phase === '--help' ? 0 : 2;
} else {
  try {
    const { default: operator } = await import('../packages/pet-domain/src/arena-nft-operator.js');
    const { default: loadPrivateSource } = await import(pathToFileURL(adapter).href);
    const source = await loadPrivateSource(phase);
    try {
      const result = await (phase === 'confirm' ? operator.confirmPetNft(source) : operator.planPetNft(source, phase));
      process.stdout.write(JSON.stringify(result) + '\n');
    } finally {
      await source.close?.();
    }
  } catch (error) {
    // Host paths, RPC errors, session detail and provider configuration stay private.
    console.error(/^nft_review_[a-zA-Z_]+$/.test(error?.message) ? error.message : 'NFT review halted. Check the trusted local inputs and compiled ABIs.');
    process.exitCode = 1;
  }
}
