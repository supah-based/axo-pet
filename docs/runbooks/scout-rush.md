# Scout Rush • AXO-027

## Ownership and activation

Streams scores a finished three-question multiplayer game and attests to the two players’ results. The existing AXO.pet Hatchery host verifies the requesting wallet, computes the award and records both credits. This repository provides migration inputs and a host adapter. Its public preview and standalone read server cannot grant XP.

1. Review the engine changes against the active host and apply only the relevant hunks from `packages/pet-domain/src/engine.js`. Place `packages/pet-domain/src/scout-rush.cjs` next to that engine. Preserve later host changes, epoch policy, session checks, and the original state repository. Keep one serialized writer across all Hatchery actions. Confirm that reads return isolated snapshots and synchronous writes commit the ledger, Pet and event atomically. If the host uses multiple workers, use its existing serialization or transaction boundary around the complete read-modify-write.
2. Confirm `requireXpParticipation` returns the complete passport gate and `epochWindow(ms)` identifies the current open display epoch. The native `rewardEntries(state)` must return the new row immediately after `queueEpochLedgerReward` and after a fresh load with `playerId`, `reasonCode`, `displayEpochId`, `attributedAt` (ISO milliseconds), integer `amount` and unchanged `sourceId`. Verify that the host accepts the dedicated off-chain `SCOUT_RUSH` reason through normalization and dashboard totals. Never substitute a contract feeding or research receipt. Adapt and retest incompatible host interfaces before activation.
3. Register **POST /api/hatchery/scout-rush** behind the existing signed Hatchery wallet session, origin and CSRF validation, request-size limit, abuse limits and audit controls. Use the adapter from `apps/pet-api/src/hatchery-scout-rush.cjs`. Serve private, uncached JSON. Use the existing sanitized error mapper. Never log the body, MAC, secret, session or player receipts.

```js
// Inside the authenticated handler, with the original parsed body.
const result = handleScoutRush(hatchery, authenticatedOwner, body);
return sendPrivateJson(result);
```

4. Generate a dedicated random 32-byte secret in the operator’s secret manager. Provision it as `AXO_SCOUT_RUSH_SECRET` (64 lowercase hexadecimal characters) on the trusted Streams and Hatchery servers only. Pass `scoutRushSecret: process.env.AXO_SCOUT_RUSH_SECRET` into `createHatcheryEngine`. Maintain synchronized clocks and HTTPS. No browser, query string, client bundle, repository or handoff may contain this value.
5. The existing signed **GET /api/hatchery** must preserve `scoutRush` on a hatched wallet’s private snapshot. Omit this capability from public responses. Missing or invalid configuration disables awards. Never infer a payout from a changed total alone.

## Protocol and limits

The request contains exactly `{proof, mac}`. The proof contains `version: 1` and the fields below in the signed message after the domain. The lowercase hex MAC is HMAC-SHA256 over the UTF-8 bytes of the following JavaScript expression using the 32 decoded key bytes.

```js
JSON.stringify(['axo-scout-rush/v1', gameId, owner, finishedAt, correct, rivalCorrect, answered, rivalAnswered, issuedAt])
```

Use a unique 24-character base64url game ID, a lowercase EVM address matching the signed session, and integer Unix milliseconds. Issue only after the game ends. A proof expires after 90 seconds, with up to 5 seconds of forward clock skew. The match must be less than 24 hours old. An initial award requires an open native epoch matching the finish time, a verified wallet, a hatched Pet, complete participation and no suspension or Alpha Mining block.

Both players must have answered two or three questions. Each earns 2 XP per correct answer plus 2 for a win. A tie earns no bonus. The host credits equal Pet and Epoch XP, up to 8 per game and 24 per wallet per UTC finish date. The last award may be smaller. No points or exhausted limits produce `scout_rush_no_points` or `scout_rush_daily_limit`. These produce no ledger write. Scout Rush does not consume contract nominations or count as a research receipt.

A successful POST returns `{receipt}`. The signed GET returns `scoutRush: {version: 1, eligible, epochId, startsAt, endsAt, previousEpochId, receipts}` with only this wallet’s last 24 hours of awards. Use Unix milliseconds for the opening and closing times. During a rollover the prior epoch ID permits recovery of a previously committed receipt. New credits still require the current epoch. Each receipt has `version, id, gameId, owner, epochId, finishedAt, correct, rivalCorrect, petXp, epochXp`. The ID is deterministic per wallet and game, independent of proof issuance time. The native ledger source ID encodes `gameId:correct:rivalCorrect:answered:rivalAnswered`. Keep that value and the attributed finish time intact, including milliseconds. A retry of the same score returns the stored receipt. Conflicting scores or finish times are rejected.

## Verification and rollback

- Run `npm run test:pet-api` and `npm run check`. On isolated host state, complete a game with two eligible signed test accounts and verify the corresponding XP deltas in each Pet and the current epoch ledger. Check the exact matching receipt on an independent signed read. Verify neither wallet sees the other’s receipt.
- Drop one HTTP response after committing. Restart the test writer, then retry with a fresh proof for that game. The same receipt must return with no further XP, event or ledger row. Check concurrent retries under the host’s real write serialization.
- Check expired proofs, malformed fields, wrong wallet, incomplete participation, closed epoch, daily limits across UTC midnight, unsupported configuration and a failed save. Confirm native feeding and the signed snapshot still work. Return only sanitized results, source revisions and blockers to the operator.
- To disable, stop issuance on Streams and remove the Hatchery secret configuration. Keep the existing ledger, reason support and credits intact. Reconcile ambiguous outcomes by private receipt lookup before retrying. Never recreate paid matches by hand or replay a second ledger.
