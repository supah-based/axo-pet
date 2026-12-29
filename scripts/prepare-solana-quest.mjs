import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { createSolanaQuest } from '../apps/hatchery-web/solana-quest.mjs';

// The complete Hatchery controller belongs to the host. Produce a separate,
// reviewable candidate. Stop on changed integration points or a second application.
export function prepareQuest(original) {
  let source = original.replaceAll('\r\n', '\n');
  if (source.includes('const solanaQuest =')) throw Error('Solana quest already installed');
  function edit(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw Error('Review changed host anchor ' + anchor.slice(0, 68));
    source = source.replace(anchor, () => replacement);
  }
  const state = '  let hatchery = null;';
  edit(state, state + '\n  const solanaQuest = (' + createSolanaQuest.toString() + ')();');
  const errorMap = '  const errorMessage = (error) => ({';
  edit(errorMap, errorMap + `
    solana_invalid_mint: 'Use an initialized Solana mainnet mint. Pool, program and wallet addresses cannot earn XP.',
    solana_verification_unavailable: 'Solana verification was unavailable. Check your scout history before retrying.',
    solana_scout_unavailable: 'Solana scouting is offline.',
    solana_scout_busy: 'A mint check is in progress. Please wait.',
    solana_pet_changed: 'Your companion changed. Refresh the Hatchery before feeding.',
    cross_chain_nomination_duplicate: 'You already scouted this token.',
    cross_chain_nomination_daily_limit: 'Your three cross-chain scouts reset at 00:00 UTC.',`);
  const quests = '  function renderQuests() {';
  edit(quests, quests + '\n    solanaQuest.render(document, hatchery?.solanaScout);');
  const row = 'if (nominationList) nominationList.innerHTML = (hatchery.crossChainNominations || []).slice(0, 5).map((item) => {';
  edit(row, row + "\n      if (item.chain === 'solana') return '<p>' + escapeHtml(solanaQuest.receipt(item, item.address)) + '</p>';");
  const prefill = 'if (allowedPrefill) $(\'#contract-feed-form\').elements.contractAddress.value = requestedContract;';
  edit(prefill, prefill.replace('if (allowedPrefill)', 'if (allowedPrefill || solanaQuest.reference(requestedContract))'));
  const selection = "const chainBoundReference = selectedChain !== 'auto' &&";
  edit(selection, `const solana = solanaQuest.choice(reference, selectedChain, hatchery?.solanaScout);
    if (solana?.error) return setMessage($('#quest-message'), solana.error, 'error');
    const chainBoundReference = solana ? solana.data : selectedChain !== 'auto' &&`);
  const loading = "selectedChain === 'auto' && /^0x[0-9a-fA-F]{40}$/.test(reference) ?";
  edit(loading, "solana ? 'Verifying finalized Solana mint…' : " + loading);
  const result = 'if (result.result?.nomination) {';
  edit(result, `if (solana) {
          const receipt = solanaQuest.receipt(result.result?.nomination, solana.mint);
          const confirmed = receipt.startsWith('Solana ·');
          setMessage(message, receipt, confirmed ? 'success' : 'error');
          if (confirmed) form.reset();
          return;
        }
        ` + result);
  new Script(source, { filename: 'hatchery-solana.js' });
  return source;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw Error('Provide the current hatchery.js and a new candidate filename');
  await writeFile(output, prepareQuest(await readFile(input, 'utf8')), { flag: 'wx' });
}
