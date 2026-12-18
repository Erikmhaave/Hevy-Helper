import { $, api, emptyState, escapeHtml, fmtNum, fmtWeight, isStaleRequest, showToast, state, unitLabel, toDisplay } from './core.js';
import { renderLineChart, SVG } from './charts.js';

export async function loadMeasurements() {
  try {
    const progress = await api('/api/progress');
    renderComposition(progress.composition);
    renderMeasurementFields(progress.measurements);
    renderMeasurementChart(progress);
    $('composition-note').textContent = progress.composition?.note ?? '';
  } catch (err) {
    if (isStaleRequest(err)) return;
    showToast(`Could not load measurements: ${err.message}`, 'error');
  }
}

function renderComposition(composition) {
  const el = $('composition');
  if (!composition) {
    el.innerHTML = emptyState('No measurements yet.');
    return;
  }
  const chips = [
    { label: 'Latest weight', value: composition.latestWeightKg == null ? '—' : fmtWeight(composition.latestWeightKg) },
    { label: 'Body fat', value: composition.latestFatPercent == null ? '—' : `${composition.latestFatPercent}%` },
    {
      label: 'Fat change',
      value: composition.fatPercentChange == null ? '—' : `${composition.fatPercentChange > 0 ? '+' : ''}${composition.fatPercentChange} pp`,
    },
    { label: 'Lean mass', value: composition.leanMassKg == null ? '—' : fmtWeight(composition.leanMassKg) },
    { label: 'Lean change', value: composition.leanMassChangeKg == null ? '—' : fmtWeight(composition.leanMassChangeKg) },
    { label: 'FFMI', value: composition.ffmi == null ? '—' : fmtNum(composition.ffmi) },
    { label: 'FFMI (normalised)', value: composition.ffmiNormalized == null ? '—' : fmtNum(composition.ffmiNormalized) },
    { label: 'To target', value: composition.toTargetKg == null ? '—' : fmtWeight(composition.toTargetKg) },
  ];
  el.innerHTML = chips
    .map((chip) => `<div class="measure-chip"><div class="m-label">${chip.label}</div><div class="m-value">${chip.value}</div></div>`)
    .join('');
}

function renderMeasurementFields(measurements) {
  const el = $('measurements');
  if (!measurements?.latest) {
    el.innerHTML = emptyState('No body measurements logged in Hevy yet.');
    const select = $('measure-field');
    if (select) select.innerHTML = '';
    return;
  }
  const entries = Object.entries(measurements.latest)
    .filter(([key, value]) => !['date', 'id'].includes(key) && typeof value === 'number')
    .slice(0, 10);
  el.innerHTML = entries
    .map(
      ([key, value]) =>
        `<div class="measure-chip"><div class="m-label">${escapeHtml(key.replace(/_/g, ' '))} · ${escapeHtml(measurements.latest.date)}</div>
          <div class="m-value">${key.endsWith('_kg') ? fmtWeight(value) : fmtNum(value, 2)}</div></div>`,
    )
    .join('');
  const select = $('measure-field');
  select.innerHTML = measurements.fields
    .map(
      (field) =>
        `<option value="${escapeHtml(field.field)}"${field.field === state.measureField ? ' selected' : ''}>${escapeHtml(field.field.replace(/_/g, ' '))}</option>`,
    )
    .join('');
  if (!measurements.fields.some((field) => field.field === state.measureField) && measurements.fields.length) {
    state.measureField = measurements.fields[0].field;
    select.value = state.measureField;
  }
  state.measurements = measurements;
  renderFieldStats();
}

export function renderFieldStats() {
  const measurements = state.measurements;
  if (!measurements) return;
  const field = measurements.fields.find((entry) => entry.field === state.measureField) ?? measurements.fields[0];
  if (!field) {
    $('measure-field-stats').innerHTML = '';
    return;
  }
  const isKg = field.field.endsWith('_kg');
  const suffix = isKg ? '' : field.field.endsWith('_cm') ? 'cm' : field.field.endsWith('_percent') ? '%' : '';
  $('measure-field-stats').innerHTML = [
    { label: 'Samples', value: field.samples },
    { label: 'Latest', value: isKg ? fmtWeight(field.latest) : `${fmtNum(field.latest, 2)} ${suffix}` },
    {
      label: 'Change',
      value: field.change == null ? '—' : isKg ? fmtWeight(field.change) : `${field.change} ${suffix}`,
    },
    {
      label: 'Per week',
      value: field.slopePerWeek == null ? '—' : isKg ? fmtWeight(field.slopePerWeek, 2) : `${fmtNum(field.slopePerWeek, 2)} ${suffix}/wk`,
    },
    { label: 'R²', value: field.r2 == null ? '—' : fmtNum(field.r2, 3) },
  ]
    .map((chip) => `<div class="measure-chip"><div class="m-label">${chip.label}</div><div class="m-value">${chip.value}</div></div>`)
    .join('');
}

export async function renderMeasurementChart(progress) {
  const field = progress.measurements.fields.find((entry) => entry.field === state.measureField);
  const points = (field?.series ?? []).map((entry) => ({ date: entry.date, value: entry.value }));
  const isKg = (field?.field ?? '').endsWith('_kg');
  const projection =
    field?.slopePerWeek != null && points.length
      ? points[points.length - 1].value + field.slopePerWeek * 12
      : null;
  renderLineChart($('weight-chart'), points, {
    yLabel: isKg ? `Weight (${unitLabel()})` : (field?.field ?? '').replace(/_/g, ' '),
    color: SVG.green,
    format: (value) => (isKg ? fmtNum(toDisplay(value), 1) : fmtNum(value, 1)),
    projection,
    projectionDays: 84,
    projectionLabel: '12-week projection',
  });
}
