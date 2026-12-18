import { $, api, emptyState, escapeHtml, fmtNum, fmtWeight, isStaleRequest, showToast } from './core.js';

export async function loadToday() {
  try {
    const today = await api('/api/today');
    $('today-date').textContent = `${today.weekday} · ${today.date}`;
    $('today-summary').innerHTML = `
      <div class="today-headline">
        <div><span class="fineprint">Detected split</span><div class="today-split">${escapeHtml(today.split?.label ?? '—')}</div></div>
        <div><span class="fineprint">Suggested session</span><div class="today-split">${escapeHtml(today.suggestedSessionType ?? '—')}</div></div>
        <div><span class="fineprint">Confidence</span><div class="today-split">${Math.round((today.split?.confidence ?? 0) * 100)}%</div></div>
      </div>`;
    $('today-focus').innerHTML = (today.focus ?? [])
      .map(
        (focus) => `<div class="measure-chip">
          <div class="m-label">${escapeHtml(focus.label)} · ${escapeHtml(focus.status?.label ?? '')}</div>
          <div class="m-value">${fmtNum(focus.weeklySets)} sets/wk</div>
          <div class="fineprint">${focus.daysSince == null ? 'never trained' : `${focus.daysSince}d since last`} · priority ${focus.priority}</div>
        </div>`,
      )
      .join('');
    $('today-rest').textContent = today.restAdvice ?? '';
    $('today-exercises').innerHTML =
      (today.exercises ?? [])
        .map(
          (exercise) => `<div class="ex-card static">
            <div class="ex-card-head">
              <div class="ex-card-title"><span class="ex-name">${escapeHtml(exercise.title)}</span>
                <span class="muscle-chip">${escapeHtml(String(exercise.muscleLabel ?? '').toLowerCase())}</span>
                ${exercise.stalled ? '<span class="plateau-flag">stalled</span>' : ''}
              </div>
              <div class="ex-card-meta">
                <span>${exercise.target ? `target ${fmtWeight(exercise.target.weightKg)} × ${exercise.target.reps}` : 'pick your own target'}</span>
                <span>${exercise.lastTopSet ? `last ${fmtWeight(exercise.lastTopSet.weightKg)} × ${exercise.lastTopSet.reps}` : 'no previous data'}</span>
                <span>${escapeHtml(exercise.reason ?? '')}</span>
              </div>
            </div>
          </div>`,
        )
        .join('') || emptyState('No exercises matched — sync or log a session first.');
    $('today-rationale').innerHTML = (today.rationale ?? []).map((line) => `<li>${escapeHtml(line)}</li>`).join('');
    $('today-gaps').innerHTML =
      (today.gaps ?? [])
        .slice(0, 8)
        .map(
          (gap) =>
            `<span class="gap-chip">${escapeHtml(gap.label)} <span class="fineprint">${gap.daysSince == null ? 'never' : `${gap.daysSince}d`}</span></span>`,
        )
        .join('') || '';
  } catch (err) {
    if (isStaleRequest(err)) return;
    showToast(`Could not build today's session: ${err.message}`, 'error');
  }
}
