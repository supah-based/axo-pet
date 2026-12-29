// Inserted into the host controller's private scope by prepare-solana-quest.mjs.
// Use its signed snapshot, form submission, refresh and error handling.
export function createSolanaQuest() {
  const network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
  const format = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  function reference(value) {
    if (typeof value !== 'string') return null;
    const link = /^https:\/\/(?:solscan\.io\/token|explorer\.solana\.com\/address)\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/.exec(value);
    const mint = value.startsWith(network + ':') ? value.slice(network.length + 1) : link?.[1] || value;
    return format.test(mint) ? mint : null;
  }
  function supported(s) {
    return s?.version === 1 && s.caipNetworkId === network && Number.isInteger(s.remainingToday)
      && s.remainingToday >= 0 && s.remainingToday <= s.dailyLimit && s.dailyLimit === 3;
  }
  function render(doc, s) {
    const form = doc.getElementById('contract-feed-form');
    if (!form) return;
    const menu = form.elements.chainId, input = form.elements.contractAddress;
    const old = menu.querySelector('option[value="solana"]');
    if (!supported(s)) {
      old?.remove();
      doc.getElementById('solana-scout-allowance')?.remove();
      return;
    }
    if (!old) {
      menu.add(new Option('SOLANA', 'solana'));
      if (menu.value === 'auto' && reference(input.value)) menu.value = 'solana';
      input.placeholder = '0x… or Solana mint or mainnet link';
      const card = form.closest('#quest-feed-contract');
      const heading = doc.querySelector('#daily-title + p');
      if (heading) heading.textContent = 'Paste a token address or mainnet explorer link. AXO verifies contract code on five EVM chains and checks initialized Solana mints at a finalized slot.';
      const copy = card?.querySelector('h3 + p');
      if (copy) copy.textContent = 'Robinhood opens Crew review. Base, Arc, Ethereum, BNB and Solana earn discovery credit. Verification alone does not establish safety.';
      const caption = card?.querySelector('.quest-setup-link + small');
      if (caption) caption.textContent = 'ELIGIBLE DISCOVERY · +8 PET XP · +8 EPOCH XP';
      const note = doc.createElement('small');
      note.id = 'solana-scout-allowance';
      note.setAttribute('aria-live', 'polite');
      form.after(note);
    }
    const note = doc.getElementById('solana-scout-allowance');
    if (note) note.textContent = 'Cross-chain scouts · ' + s.remainingToday + ' of ' + s.dailyLimit + ' left today · Resets 00:00 UTC';
  }
  function choice(raw, selected, s) {
    const mint = reference(raw);
    if (!mint && selected !== 'solana' && !/^solana:|^https:\/\/(?:solscan\.io|explorer\.solana\.com)\//.test(raw)) return null;
    if (!mint || !['auto', 'solana'].includes(selected)) return { error: 'Select Solana and paste a mainnet token mint.' };
    if (!supported(s)) return { error: 'Solana XP is unavailable on this Hatchery.' };
    if (!s.remainingToday) return { error: 'Your cross-chain scout slots reset at 00:00 UTC.' };
    return { mint, data: network + ':' + mint };
  }
  function receipt(item, expected) {
    if (item?.chain !== 'solana' || item.caipNetworkId !== network || item.address !== expected
      || !format.test(expected) || item.subjectKey !== network + ':' + expected
      || item.proof?.strength !== 'FINALIZED_INITIALIZED_MINT' || !Number.isSafeInteger(item.proof.slot) || item.proof.slot < 1
      || ![item.petXpAwarded, item.epochXpAwarded].every(n => Number.isSafeInteger(n) && n >= 0)) {
      return 'Check your Hatchery history. The exact mint receipt could not be verified.';
    }
    return 'Solana · ' + expected.slice(0, 6) + '…' + expected.slice(-5) + ' · Finalized slot ' + item.proof.slot
      + ' · +' + item.petXpAwarded + ' Pet XP · +' + item.epochXpAwarded + ' Epoch XP';
  }
  return { render, reference, choice, receipt };
}
