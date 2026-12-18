import { $, api, emptyState, escapeHtml, fmtDateTime, fmtHours, fmtNum, fmtVolume, fmtWeight, isStaleRequest, state } from './core.js';

function rpeCell(rpe) {
  if (rpe == null || rpe === '') return '—';
  const value = Math.min(10, Math.max(6, Math.round(Number(rpe) || 6)));
  return `<div class="rpe-bar rpe-${value}" title="RPE ${value}"><div class="rpe-fill"></div><span class="rpe-num">${value}</span></div>`;
}

export async function loadWorkouts() {
  const el = $('workout-list');
  const prev = $('prev-page');
  const next = $('next-page');
  if (!el) return;
  prev.disabled = true;
  next.disabled = true;
  el.innerHTML = '<div class="skeleton sk-200"></div>';
  const params = new URLSearchParams({ page: state.page, pageSize: 20, q: state.query });
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  let data;
  try {
    data = await api(`/api/workouts?${params}`);
  } catch (err) {
    if (isStaleRequest(err)) return;
    el.innerHTML = emptyState(`Could not load workouts: ${err.message}`);
    $('page-info').textContent = '';
    return;
  }
  if (!data.workouts.length) {
    el.innerHTML = emptyState(state.query ? `No workouts match “${state.query}”.` : 'No workouts in this range.');
  } else {
    el.innerHTML = data.workouts
      .map(
        (workout, index) => `<div class="workout-item">
        <div class="workout-head" role="button" tabindex="0" aria-label="Toggle workout details" aria-expanded="false">
          <span class="workout-title">${escapeHtml(workout.title || 'Workout')}</span>
          <span class="workout-summary">${workout.stats.sets} sets · ${fmtVolume(workout.stats.volumeKg)}${workout.stats.durationMin ? ` · ${fmtHours(workout.stats.durationMin)}` : ''}${workout.stats.avgRpe ? ` · RPE ${workout.stats.avgRpe}` : ''}${workout.stats.cardioMinutes ? ` · ${workout.stats.cardioMinutes}m cardio` : ''}</span>
          <span class="workout-date">${fmtDateTime(workout.start_time)}</span>
          <span class="chevron">›</span>
        </div>
        <div class="workout-detail" data-loaded="${index === 0 ? '1' : '0'}">${index === 0 ? renderWorkoutDetail(workout) : ''}</div>
      </div>`,
      )
      .join('');
    el.querySelectorAll('.workout-head').forEach((head, index) => {
      const toggle = () => {
        const card = head.parentElement;
        const open = card.classList.toggle('open');
        head.setAttribute('aria-expanded', String(open));
        const detail = card.querySelector('.workout-detail');
        if (open && detail.dataset.loaded !== '1') {
          detail.innerHTML = renderWorkoutDetail(data.workouts[index]);
          detail.dataset.loaded = '1';
        }
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggle();
        }
      });
    });
  }
  $('page-info').textContent = `Page ${data.page} of ${data.pageCount} · ${data.total} workouts`;
  prev.disabled = data.page <= 1;
  next.disabled = data.page >= data.pageCount;
}

function renderWorkoutDetail(workout) {
  return (workout.exercises ?? [])
    .map((exercise) => {
      const sets = (exercise.sets ?? []).filter((set) => set.type !== 'warmup');
      const warmups = (exercise.sets ?? []).filter((set) => set.type === 'warmup');
      const rows = sets
        .map(
          (set, index) => `<tr>
            <td>${index + 1}</td>
            <td>${set.type !== 'normal' ? `<span class="set-type">${escapeHtml(set.type)}</span>` : ''}</td>
            <td>${set.weight_kg != null && set.weight_kg !== '' ? fmtWeight(set.weight_kg) : set.duration_seconds != null ? `${fmtNum(set.duration_seconds / 60, 1)} min` : set.distance_meters != null ? `${fmtNum(set.distance_meters, 0)} m` : '—'}</td>
            <td>${set.reps ?? '—'}</td>
            <td>${rpeCell(set.rpe)}</td>
          </tr>`,
        )
        .join('');
      return `<div class="exercise-block">
        <div class="exercise-block-head"><strong>${escapeHtml(exercise.title)}</strong>
          ${exercise.notes ? `<span class="fineprint">${escapeHtml(exercise.notes)}</span>` : ''}
          ${warmups.length ? `<span class="fineprint">${warmups.length} warm-up ${warmups.length === 1 ? 'set' : 'sets'}</span>` : ''}
        </div>
        ${
          rows
            ? `<div class="table-scroll"><table class="set-table"><thead><tr><th>#</th><th></th><th>Weight</th><th>Reps</th><th>RPE</th></tr></thead><tbody>${rows}</tbody></table></div>`
            : '<p class="fineprint">No working sets.</p>'
        }
      </div>`;
    })
    .join('');
}
