import { $, api, emptyState, escapeHtml, fmtNum, fmtWeight, isStaleRequest, showToast, state } from './core.js';

export function applyBarWidths(container) {
  const nodes = container?.querySelectorAll?.('[data-pct]') ?? [];
  for (const node of nodes) {
    const pct = Number(node.dataset.pct);
    if (!Number.isFinite(pct)) continue;
    const value = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    if (node.classList?.contains('balance-mark')) node.style.left = value;
    else node.style.width = value;
  }
  return nodes.length;
}

export async function loadBalance() {
  try {
    const data = await api(`/api/balance?days=${state.balanceDays}`);
    const balance = data.balance;
    const ratios = balance.balance;
    $('balance-summary').innerHTML = [
      { label: 'Weekly effective sets', value: fmtNum(balance.totals.weeklySets) },
      { label: 'Push : pull', value: ratios.pushPullRatio == null ? '—' : `${ratios.pushPullRatio}` },
      { label: 'Upper : lower', value: ratios.upperLowerRatio == null ? '—' : `${ratios.upperLowerRatio}` },
      { label: 'Below MEV', value: `${balance.totals.belowMev} muscles` },
      { label: 'Above MRV', value: `${balance.totals.aboveMrv} muscles` },
      { label: 'Muscle source', value: balance.taxonomy.fromHevy > 0 ? `${balance.taxonomy.fromHevy} templates` : 'inferred' },
    ]
      .map((chip) => `<div class="measure-chip"><div class="m-label">${chip.label}</div><div class="m-value">${chip.value}</div></div>`)
      .join('');

    const rows = balance.muscles
      .filter((muscle) => muscle.landmark)
      .map((muscle) => {
        const max = muscle.landmark.mrv * 1.15;
        const pct = Math.min(100, (muscle.weeklySets / max) * 100);
        const mevPct = (muscle.landmark.mev / max) * 100;
        const mavPct = (muscle.landmark.mav / max) * 100;
        return `<div class="balance-row">
          <span class="balance-muscle">${escapeHtml(muscle.label)}</span>
          <div class="balance-bar" title="MEV ${muscle.landmark.mev} · MAV ${muscle.landmark.mav} · MRV ${muscle.landmark.mrv}">
            <div class="balance-fill status-${muscle.status.code}" data-pct="${pct.toFixed(1)}"></div>
            <span class="balance-mark" data-pct="${mevPct.toFixed(1)}" title="MEV ${muscle.landmark.mev}"></span>
            <span class="balance-mark mav" data-pct="${mavPct.toFixed(1)}" title="MAV ${muscle.landmark.mav}"></span>
          </div>
          <span class="balance-value">${fmtNum(muscle.weeklySets)}/wk</span>
          <span class="balance-status status-${muscle.status.code}">${escapeHtml(muscle.status.code.replace(/_/g, ' '))}</span>
          <span class="balance-since">${muscle.daysSince == null ? 'never' : `${muscle.daysSince}d`}</span>
        </div>`;
      })
      .join('');
    $('balance-table').innerHTML =
      `<div class="balance-row balance-head" aria-hidden="true">
        <span class="balance-muscle">Muscle</span>
        <span class="balance-bar-title">Weekly sets vs MEV / MAV / MRV</span>
        <span class="balance-value">Sets/wk</span>
        <span class="balance-status">Status</span>
        <span class="balance-since">Last</span>
      </div>${rows}`;
    applyBarWidths($('balance-table'));
    $('balance-note').textContent =
      'Effective sets are RPE-weighted working sets (primary muscle full credit, secondary half). MEV/MAV/MRV are configurable defaults, not individual prescriptions.';

    const split = data.split;
    $('split-badge').textContent = split.label;
    $('split-detail').innerHTML = `
      <p class="fineprint">Confidence ${Math.round(split.confidence * 100)}% over ${split.sessionsAnalyzed} sessions.</p>
      <ul class="plain-list">${split.rotation
        .map((entry) => `<li><span>${escapeHtml(entry.type)}</span><span>${entry.sessions} sessions</span></li>`)
        .join('')}</ul>`;

    $('balance-flags').innerHTML = (data.antagonists.flags ?? []).length
      ? data.antagonists.flags.map((flag) => `<li>${escapeHtml(flag.detail)}</li>`).join('')
      : '<li class="fineprint">No antagonist imbalance detected in this window.</li>';

    $('relative-strength').innerHTML =
      (data.relativeStrength.lifts ?? [])
        .map(
          (lift) => `<div class="measure-chip"><div class="m-label">${escapeHtml(lift.label)} · ${escapeHtml(lift.exercise)}</div>
          <div class="m-value">${fmtWeight(lift.e1rmKg)} <span class="tier">${escapeHtml(lift.classification?.tier ?? '—')}</span></div>
          <div class="fineprint">${lift.ratio != null ? `${lift.ratio}× body weight` : 'no body weight logged'}</div></div>`,
        )
        .join('') || emptyState('Log a squat, bench, deadlift, press, row or pull-up to see relative strength.');
    $('relative-note').textContent = data.relativeStrength.note;

    const symmetry = data.relativeStrength.symmetry ?? [];
    $('symmetry').innerHTML = symmetry.length
      ? `<h3>Left / right symmetry</h3><div class="measurements measure-grid">${symmetry
          .map(
            (entry) => `<div class="measure-chip"><div class="m-label">${escapeHtml(entry.label)}</div>
              <div class="m-value">${entry.diffCm > 0 ? '+' : ''}${entry.diffCm} cm</div>
              <div class="fineprint">${entry.dominant === 'even' ? 'even' : `${entry.dominant} dominant`} · ${entry.diffPct}%</div></div>`,
          )
          .join('')}</div>`
      : '';

    $('balance-gaps').innerHTML =
      (data.gaps ?? [])
        .slice(0, 10)
        .map(
          (gap) => `<span class="gap-chip">${escapeHtml(gap.label)}
          <span class="fineprint">${gap.daysSince == null ? 'never trained' : `${gap.daysSince}d`} · ${fmtNum(gap.weeklySets)} sets/wk</span></span>`,
        )
        .join('') || '<p class="fineprint">Nothing stale — every tracked muscle was trained recently.</p>';
  } catch (err) {
    if (isStaleRequest(err)) return;
    showToast(`Could not load balance: ${err.message}`, 'error');
  }
}
