import { escapeHtml, emptyState, fmtCompact, fmtNum, toDisplay } from './core.js';

export const SVG = {
  grid: 'rgba(255,255,255,0.06)',
  axis: '#626b7d',
  label: '#98a1b3',
  accent: '#7c9bff',
  green: '#4ade80',
  amber: '#fbbf24',
};

export function downsamplePoints(points, max = 120) {
  const limit = Math.max(2, Math.floor(Number(max) || 120));
  if (points.length <= limit) return points;
  const step = (points.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, index) => points[Math.round(index * step)]);
}

function setChartLabel(el, text) {
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', text);
}

function svgGrid({ W, PL, PR, PT, ih, label, xOffset = 8 }) {
  return [0, 0.5, 1]
    .map((tick) => {
      const y = PT + ih - tick * ih;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="${SVG.grid}" stroke-width="1"/>
        <text x="${PL - xOffset}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="${SVG.axis}" text-anchor="end">${label(tick)}</text>`;
    })
    .join('');
}

function axisTitles({ PL, PT, iw, ih, H, yLabel, xLabel }) {
  return `<text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="11" fill="${SVG.axis}" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">${escapeHtml(yLabel)}</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="11" fill="${SVG.axis}" text-anchor="middle">${escapeHtml(xLabel)}</text>`;
}

export function renderLineChart(
  el,
  points,
  {
    color = SVG.accent,
    yLabel = '',
    xLabel = 'Date',
    format = (value) => fmtNum(value),
    projection = null,
    projectionDays = 84,
    projectionLabel = 'Projection',
    label = 'Trend chart',
  } = {},
) {
  if (!el) return;
  const data = downsamplePoints((points ?? []).filter((point) => Number.isFinite(Number(point.value))), 120);
  if (data.length < 2) {
    el.innerHTML = emptyState('Not enough points yet.');
    el.removeAttribute('role');
    el.removeAttribute('aria-label');
    return;
  }
  const W = 720;
  const H = 210;
  const PL = 58;
  const PR = 14;
  const PT = 14;
  const PB = 30;
  const iw = W - PL - PR;
  const ih = H - PT - PB;
  const hasProjection = projection != null && Number.isFinite(Number(projection));
  const values = data.map((point) => Number(point.value));
  if (hasProjection) values.push(Number(projection));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max(0.5, (max - min) * 0.1);
  const low = min - pad;
  const high = max + pad;
  const timestamps = data.map((point) => Date.parse(String(point.date ?? '')));
  const hasTimes = timestamps.every((time) => Number.isFinite(time));
  const firstTime = hasTimes ? timestamps[0] : 0;
  const lastTime = hasTimes ? timestamps[timestamps.length - 1] : data.length - 1;
  const projectionOffset = hasTimes ? Math.max(1, Number(projectionDays) || 84) * 86_400_000 : 4;
  const domainEnd = lastTime + (hasProjection ? projectionOffset : 0);
  const sx = (index) => {
    if (!hasTimes) {
      const slots = data.length - 1 + (hasProjection ? 4 : 0);
      return PL + (index / Math.max(1, slots)) * iw;
    }
    return PL + ((timestamps[index] - firstTime) / Math.max(1, domainEnd - firstTime)) * iw;
  };
  const lastX = sx(data.length - 1);
  const projectionX = hasProjection ? PL + iw : lastX;
  const sy = (value) => PT + ih - ((value - low) / (high - low)) * ih;
  const line = data.map((point, index) => `${sx(index).toFixed(1)},${sy(Number(point.value)).toFixed(1)}`).join(' ');
  const dots = data
    .map(
      (point, index) =>
        `<circle class="chart-dot" cx="${sx(index).toFixed(1)}" cy="${sy(Number(point.value)).toFixed(1)}" r="3.5" fill="${color}"><title>${escapeHtml(point.date ?? '')}: ${escapeHtml(format(Number(point.value)))}</title></circle>`,
    )
    .join('');
  const projectionLine = hasProjection
    ? `<line x1="${lastX.toFixed(1)}" y1="${sy(Number(data[data.length - 1].value)).toFixed(1)}" x2="${projectionX.toFixed(1)}" y2="${sy(Number(projection)).toFixed(1)}" stroke="${SVG.amber}" stroke-width="2" stroke-dasharray="5 4"/>`
    : '';
  setChartLabel(el, `${label}: ${data.length} points from ${data[0].date ?? ''} to ${data[data.length - 1].date ?? ''}, ${format(Number(data[0].value))} to ${format(Number(data[data.length - 1].value))}`);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
    ${svgGrid({ W, PL, PR, PT, ih, label: (tick) => format(low + tick * (high - low)) })}
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2"/>
    ${projectionLine}
    ${dots}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="${SVG.label}">${escapeHtml(data[0].date ?? '')}</text>
    <text x="${lastX.toFixed(1)}" y="${H - 16}" font-size="10" fill="${SVG.label}" text-anchor="${hasProjection ? 'middle' : 'end'}">${escapeHtml(data[data.length - 1].date ?? '')}</text>
    ${hasProjection ? `<text x="${W - PR}" y="${H - 16}" font-size="10" fill="${SVG.amber}" text-anchor="end">${escapeHtml(projectionLabel)}</text>` : ''}
    ${axisTitles({ PL, PT, iw, ih, H, yLabel, xLabel })}
  </svg>`;
}

export function renderBarChart(
  el,
  items,
  {
    valueKey = 'value',
    labelKey = 'label',
    color = SVG.accent,
    format = (value) => fmtCompact(value),
    axisFormat = null,
    xLabel = 'Week',
    labelEvery = 0,
    label = 'Bar chart',
  } = {},
) {
  if (!el) return;
  if (!items?.length) {
    el.innerHTML = emptyState('No data yet.');
    el.removeAttribute('role');
    el.removeAttribute('aria-label');
    return;
  }
  const W = 720;
  const H = 200;
  const PL = 58;
  const PR = 14;
  const PT = 14;
  const PB = 34;
  const iw = W - PL - PR;
  const ih = H - PT - PB;
  const max = Math.max(...items.map((item) => Number(item[valueKey]) || 0), 1);
  const slot = iw / items.length;
  const every = labelEvery > 0 ? labelEvery : Math.max(1, Math.ceil(items.length / 6));
  const bars = items
    .map((item, index) => {
      const value = Number(item[valueKey]) || 0;
      const height = (value / max) * ih;
      const x = PL + index * slot + slot * 0.15;
      const y = PT + ih - height;
      const width = slot * 0.7;
      const showLabel = index % every === 0 || index === items.length - 1;
      return `<rect class="chart-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, width).toFixed(1)}" height="${Math.max(0, height).toFixed(1)}" rx="3" fill="${color}" opacity="0.85"><title>${escapeHtml(item[labelKey] ?? '')}: ${escapeHtml(format(value))}</title></rect>${
        showLabel
          ? `<text x="${(x + width / 2).toFixed(1)}" y="${H - 18}" font-size="10" fill="${SVG.label}" text-anchor="middle">${escapeHtml(item[labelKey] ?? '')}</text>`
          : ''
      }`;
    })
    .join('');
  setChartLabel(el, `${label}: ${items.length} values, highest ${format(max)}`);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${svgGrid({ W, PL, PR, PT, ih, label: (tick) => (axisFormat ?? format)(tick * max) })}${bars}<text x="${W / 2}" y="${H - 3}" font-size="11" fill="${SVG.axis}" text-anchor="middle">${escapeHtml(xLabel)}</text></svg>`;
}

export function volumeChart(el, months) {
  if (!months?.length) {
    el.innerHTML = emptyState('Sync to load monthly volume.');
    return;
  }
  renderBarChart(
    el,
    months.slice(-12).map((month) => ({ label: month.month.slice(5), value: month.volumeKg })),
    {
      format: (value) => fmtCompact(toDisplay(value)),
      axisFormat: (value) => fmtCompact(toDisplay(value)),
      color: SVG.accent,
      xLabel: 'Month',
      label: 'Monthly volume',
    },
  );
}

export function weekdayStrip(el, weekdays) {
  if (!el) return;
  if (!weekdays?.length) {
    el.innerHTML = '';
    el.removeAttribute('role');
    el.removeAttribute('aria-label');
    return;
  }
  const max = Math.max(...weekdays.map((day) => day.count), 1);
  el.innerHTML = weekdays
    .map(
      (day) => `<div class="weekday-cell" title="${escapeHtml(day.label)}: ${day.count} session${day.count === 1 ? '' : 's'}">
        <span class="weekday-bar"><span class="weekday-fill" data-pct="${Math.round((day.count / max) * 100)}"></span></span>
        <span class="weekday-label">${escapeHtml(String(day.label).slice(0, 1))}</span>
      </div>`,
    )
    .join('');
  for (const fill of el.querySelectorAll?.('[data-pct]') ?? []) {
    const pct = Number(fill.dataset.pct);
    if (Number.isFinite(pct)) fill.style.height = `${Math.max(2, Math.min(100, pct))}%`;
  }
  setChartLabel(
    el,
    `Sessions by weekday: ${weekdays.map((day) => `${day.label} ${day.count}`).join(', ')}`,
  );
}
