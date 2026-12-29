# Solana contract feeding • AXO-026

This is a source handoff for the existing AXO host. The original signed Hatchery and its state repository remain the sole issuers of Pet XP and Epoch XP. Never copy player state to the Pet workspace or start a second ledger. No Solana wallet, private key, transaction, mint or token approval is involved.

## Expected behavior

An eligible signed player submits a Solana mainnet mint, a Solscan token link, a mainnet Explorer address link or a case-sensitive `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:<mint>` reference. The existing account earns 8 Pet XP and 8 Epoch XP from the same `MULTICHAIN_CONTRACT_DISCOVERY` policy as Base, Arc, Ethereum and BNB. All five share three nominations per wallet per UTC day. The same wallet may nominate a given mint once. A previously researched mint still needs a new, explicit submission. No retroactive credits.

Robinhood retains its separate Crew path. An initialized mint does not prove that the token is safe, liquid or tradable. Scout receipts never grant heat votes, affect production rankings, or alter trust.

## Source integration for AXO on OpenClaw

1. Compare the host revision to the engine migration input in this PR. Apply **only the engine hunks** to the host's authoritative Hatchery engine. Preserve later host logic, the registry, state repository, event writer, signing, settlement and the existing epoch ledger. Place `packages/pet-domain/src/chain-nominations.cjs` and `solana-scout.cjs` beside the engine. Resolve the host registry path as it was before. Verify that `requireXpParticipation` returns the passport gate, `epochWindow(...).id` identifies the host epoch and the state repository uses isolated snapshots and synchronous atomic writes. Retain the single serialized writer. If the deployed interfaces differ, stop and adapt them before enabling the capability.
2. Keep the existing authenticated `POST /api/hatchery/feed`. Preserve its session, origin, CSRF, size, rate and audit checks. Import `handleSolanaFeed` from `apps/pet-api/src/hatchery-solana-feed.cjs` using the reviewed source checkout. If copying the adapter, point its single require at the same `solana-scout.cjs`. Insert this branch after authentication and body validation, before EVM address resolution. Use the existing response/error mapper. Map verification failures to a retryable sanitized error and reject invalid inputs and duplicates. Never fall through to EVM on a thrown error.

```js
// body is the original parsed JSON. authenticatedOwner comes from the signed session.
const pending = handleSolanaFeed(hatchery, authenticatedOwner, body);
if (pending !== null) {
  const snapshotWithReceipt = await pending;
  return sendExistingFeedResponse(snapshotWithReceipt);
}
// Continue the original EVM / Crew handler unchanged.
```

   `sendExistingFeedResponse` denotes the host's existing success writer. The adapter returns the native snapshot with `result`. No client-supplied wallet, XP, proof, chain ID, transaction or reward parameters are accepted on this path. Preserve the exact case of the original input. Use the host's error allowlist for `solana_invalid_mint`, `solana_verification_unavailable`, `solana_scout_unavailable`, `solana_scout_busy`, `solana_pet_changed`, `cross_chain_nomination_duplicate` and `cross_chain_nomination_daily_limit`.
3. Preserve `solanaScout` in private signed GET snapshots and in mutation responses. Preserve mint case, `chain: "solana"`, `caipNetworkId`, `subjectKey`, `id`, `status`, `address`, `proof`, `petXpAwarded` and `epochXpAwarded` in the signed nomination history. Omit owner addresses. The latest accepted mint must be present in the refreshed board with the same receipt ID and slot. The POST result also carries the host epoch ID. A Solana nomination has no numeric EVM chain ID. Check host serializers, persistence and history views for any EVM-only assumptions.
4. Build the web candidate from the host's current `hatchery.js`. Use a new output path and review the diff. The generator inserts the Solana option, prefill, validation, counter and receipt display into the original authenticated form. It refuses incompatible anchors or an existing output file. The base observed for this handoff was `hatchery.js?v=20261022-social-paused-truth1`.

```sh
node scripts/prepare-solana-quest.mjs /path/to/host/hatchery.js /path/to/staging/hatchery-solana.js
node --check /path/to/staging/hatchery-solana.js
```

5. Keep the original account's session. Supply `solanaRpcUrl` to `createHatcheryEngine` from the host's existing server-side HTTPS mainnet RPC configuration only after the authenticated adapter is ready. Missing configuration leaves `solanaScout` null. Never put this URL into browser configuration, logs or Git. A matching [mainnet genesis](https://namespaces.chainagnostic.org/solana/caip2) and a [finalized mint account](https://solana.com/docs/rpc/http/getaccountinfo) from the SPL Token or Token-2022 program are required. The server independently checks the mint. A Streams preview cannot authorize XP.
6. In staging, verify a signed board advertises `solanaScout.version === 1` with the network above, `dailyLimit === 3` and the remaining number of slots. Keep this capability out of public caches. Publish the reviewed asset with a new cache revision and reload the service only under the existing release gates. Streams 0.3.48 recognizes this capability per wallet. It keeps research-only mode available when the capability is absent.

## Acceptance and rollback

- Run `npm ci --ignore-scripts` and `npm run check` on Node 22.23.1 / npm 10.9.8. The focused tests are `node --test tests/solana-scout.test.mjs`. The repository fixtures exercise the issuer with isolated persistence and RPC doubles. This checkout does not contain the production HTTP service or database.
- On staging, use a test account and verify one receipt ID, a single +8 change to Pet XP, one +8 Epoch ledger entry and the correct week after reopening. Confirm no second credit for the same mint via a different link, concurrent submissions, or another browser. Mix two EVM nominations with a third Solana one, then check the fourth is rejected. Test an unverified passport, suspended account, changed pet, non-mint account, testnet, stale slot and failed provider.
- Verify old EVM receipts and Crew judgments are unchanged. Test the web form and Streams, including explicit research-only mode. Check that the dashboard never converts a failed XP request into success. Live acceptance requires an eligible player who chooses to submit. Do not use a production quest as an automated smoke test.
- Follow [release gates](release-gates.md) for private backup, rollback proof, approval and canary. Disable new Solana submissions by omitting the RPC option, retain read support for existing receipts and restore the preceding controller if needed. Never roll back player XP or erase receipts to disable the feature.
- Return the exact source SHA, sanitized host version, proof of signed capability, check results, release state and any blocker in the handoff. Keep wallet mappings, live receipts, endpoint credentials and backups private.
