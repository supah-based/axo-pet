'use strict';

// Case-sensitive mainnet subjects. No Solana public key is a player identity.
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const NETWORK = 'solana:' + GENESIS.slice(0, 32);
const PROGRAMS = new Map([
  ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'spl-token'],
  ['TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'spl-token-2022'],
]);
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const invalid = () => new Error('solana_invalid_mint');
const unavailable = () => new Error('solana_verification_unavailable');
const positive = n => Number.isSafeInteger(n) && n > 0;

function canonicalMint(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) throw invalid();
  let n = 0n;
  for (const c of value) {
    const digit = BASE58.indexOf(c);
    if (digit < 0) throw invalid();
    n = n * 58n + BigInt(digit);
  }
  if (!n || Math.ceil(n.toString(2).length / 8) + value.match(/^1*/)[0].length !== 32) throw invalid();
  return value;
}

// Call on the authenticated raw feed BEFORE EVM resolution. Other quest types
// and EVM references continue through their existing resolver unchanged.
function solanaFeed(input) {
  if (input?.taskId !== 'auto_chain_project' || input.type !== 'contract_scout' || typeof input.data !== 'string') return null;
  const raw = input.data.trim();
  if (!/^solana:|^https:\/\/(?:solscan\.io|explorer\.solana\.com)\/|^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) return null;
  if (Object.keys(input).some(k => !['taskId', 'type', 'data'].includes(k))) throw invalid();
  const link = /^https:\/\/(?:solscan\.io\/token|explorer\.solana\.com\/address)\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/.exec(raw);
  const mint = raw.startsWith(NETWORK + ':') ? raw.slice(NETWORK.length + 1) : link?.[1] || raw;
  return canonicalMint(mint);
}

function createSolanaMintReader({ rpcUrl, fetchImpl = globalThis.fetch } = {}) {
  if (!rpcUrl) return null;
  let endpoint;
  try { endpoint = new URL(rpcUrl); } catch { throw unavailable(); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash) throw unavailable();

  return async function verifyMint(mint) {
    const address = canonicalMint(mint);
    const signal = AbortSignal.timeout(9000);
    async function read(method, params = []) {
      try {
        const response = await fetchImpl(endpoint.href, {
          method: 'POST', redirect: 'error', signal, cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: method, method, params }),
        });
        if (!response.ok || !response.body) throw unavailable();
        let size = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          if ((size += chunk.byteLength) > 65536) throw unavailable();
          chunks.push(chunk);
        }
        const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (reply?.jsonrpc !== '2.0' || reply.id !== method || reply.error || reply.result == null) throw unavailable();
        return reply.result;
      } catch {
        // RPC URLs and upstream diagnostics can contain credentials.
        throw unavailable();
      }
    }
    if (await read('getGenesisHash') !== GENESIS) throw unavailable();
    const commitment = 'finalized';
    const minContextSlot = await read('getSlot', [{ commitment }]);
    if (!positive(minContextSlot)) throw unavailable();
    const result = await read('getAccountInfo', [address, { encoding: 'jsonParsed', commitment, minContextSlot }]);
    const slot = result?.context?.slot;
    if (!positive(slot) || slot < minContextSlot) throw unavailable();
    const account = result.value, parsed = account?.data?.parsed, info = parsed?.info;
    if (!account || account.executable !== false || !PROGRAMS.has(account.owner)
      || account.data?.program !== PROGRAMS.get(account.owner) || parsed?.type !== 'mint'
      || info?.isInitialized !== true || !Number.isInteger(info.decimals) || info.decimals < 0 || info.decimals > 255
      || typeof info.supply !== 'string' || !/^\d{1,20}$/.test(info.supply) || BigInt(info.supply) > 18446744073709551615n) {
      throw invalid();
    }
    return Object.freeze({ source: 'SOLANA_MAINNET_RPC', strength: 'FINALIZED_INITIALIZED_MINT',
      program: account.owner, slot, decimals: info.decimals });
  };
}

module.exports = { NETWORK, solanaFeed, createSolanaMintReader };
