import { $, api, fromDisplay, isAllowedProfileImage, renderUnitButton, requestHeaders, setUnit, showLogin, showToast, state } from './core.js';
import { fillGoalForm, goalFormPayload, handleGoalUnitChange, loadHome, loadRecords, renderGoals, renderLiftGoalRows, renderStats, setSyncStatus, updateGoalUnitLabels } from './home.js';
import { loadExerciseBrowser, renderExerciseCards } from './exercises.js';
import { loadWorkouts } from './history.js';
import { loadToday } from './today.js';
import { loadBalance } from './balance.js';
import { loadMeasurements, renderFieldStats, renderMeasurementChart } from './measurements.js';
import { loadProgress, renderProgressCompare } from './progress.js';
import { ensureModelOption, loadAiPreview, newChat, sendChat, setServerKeyAvailable, stopChat, testKey } from './ai.js';

const PAGES = ['home', 'today', 'history', 'exercises', 'balance', 'measurements', 'progress', 'records', 'ai'];

const PAGE_LOADERS = {
  home: loadHome,
  today: loadToday,
  history: loadWorkouts,
  exercises: loadExerciseBrowser,
  balance: loadBalance,
  measurements: loadMeasurements,
  progress: loadProgress,
  records: loadRecords,
  ai: loadAiPreview,
};

export function showPage(name, { focus = false } = {}) {
  if (!PAGES.includes(name)) name = 'home';
  state.currentPage = name;
  let activeLabel = name;
  document.querySelectorAll('.nav-item').forEach((button) => {
    const active = button.dataset.page === name;
    button.classList.toggle('active', active);
    if (active) {
      button.setAttribute('aria-current', 'page');
      activeLabel = button.textContent.trim() || name;
    } else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('.page').forEach((page) => {
    const active = page.id === `page-${name}`;
    page.classList.toggle('hidden', !active);
    page.setAttribute('aria-hidden', String(!active));
  });
  const currentPage = $(`page-${name}`);
  currentPage?.setAttribute('aria-label', activeLabel);
  if (focus && currentPage) {
    currentPage.setAttribute('tabindex', '-1');
    currentPage.focus({ preventScroll: true });
  }
  PAGE_LOADERS[name]?.();
  if (location.hash !== `#${name}`) history.pushState(null, '', `#${name}`);
}

async function sync() {
  const button = $('sync-btn');
  button.disabled = true;
  button.textContent = '⟳ Syncing…';
  try {
    const data = await api('/api/sync', { method: 'POST' });
    setSyncStatus(data.syncStatus);
    renderStats(data.overview);
    state.exList = null;
    state.exLimit = 60;
    state.measurements = null;
    const partial = data.syncStatus?.syncStatus === 'partial' || data.syncStatus?.syncWarnings?.length > 0;
    showToast(
      `${partial ? 'Sync completed with warnings' : 'Synced'} ${data.workouts} workouts, ${data.templates ?? 0} templates, ${data.routines ?? 0} routines`,
      partial ? 'warning' : 'success',
    );
    showPage(location.hash.replace('#', '') || 'home');
  } catch (err) {
    setSyncStatus(null, err.message);
    showToast(`Sync failed: ${err.message}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '⟳ Sync';
  }
}

async function saveGoals(event) {
  event.preventDefault();
  const payload = goalFormPayload();
  $('goals-status').textContent = 'Saving…';
  try {
    const result = await api('/api/goals', { method: 'PUT', body: JSON.stringify(payload) });
    renderGoals(result);
    $('goals-status').textContent = 'Saved';
    $('goals-form').classList.add('hidden');
    $('goals-toggle').textContent = 'Edit';
    $('goals-toggle').setAttribute('aria-expanded', 'false');
    showToast('Goals saved — projections and the coach now use them.', 'success');
  } catch (err) {
    $('goals-status').textContent = `Failed: ${err.message}`;
  }
}

function initInteractiveBackground() {
  const glow = $('bg-glow');
  const grid = document.querySelector('.bg-grid');
  const finePointer = window.matchMedia?.('(pointer: fine)').matches;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const tracking = !!glow && finePointer && !reducedMotion;
  document.addEventListener(
    'pointermove',
    (event) => {
      if (tracking) {
        glow.classList.add('is-active');
        glow.style.setProperty('--gx', `${Math.round(event.clientX)}px`);
        glow.style.setProperty('--gy', `${Math.round(event.clientY)}px`);
        if (grid) {
          const nx = event.clientX / window.innerWidth - 0.5;
          const ny = event.clientY / window.innerHeight - 0.5;
          grid.style.setProperty('--gpx', `${(-nx * 18).toFixed(1)}px`);
          grid.style.setProperty('--gpy', `${(-ny * 18).toFixed(1)}px`);
        }
      }
      const card = event.target?.closest?.('.card');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${event.clientX - rect.left}px`);
      card.style.setProperty('--my', `${event.clientY - rect.top}px`);
    },
    { passive: true },
  );
}

function bindEvents() {
  updateGoalUnitLabels();
  $('unit-btn').addEventListener('click', () => setUnit(state.unit === 'kg' ? 'lb' : 'kg'));
  window.addEventListener('hh:unit-change', (event) => {
    handleGoalUnitChange(event.detail?.previousUnit);
    showPage(location.hash.replace('#', '') || 'home');
  });

  const closeMenus = (event) => {
    document.querySelectorAll('.menu[open]').forEach((menu) => {
      if (event?.type === 'click' && menu.contains(event.target)) return;
      menu.removeAttribute('open');
    });
  };
  document.addEventListener('click', closeMenus);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenus();
  });

  const navButtons = [...document.querySelectorAll('.nav-item')];
  navButtons.forEach((button, index) => {
    button.addEventListener('click', () => showPage(button.dataset.page, { focus: true }));
    button.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % navButtons.length;
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + navButtons.length) % navButtons.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = navButtons.length - 1;
      if (next == null) return;
      event.preventDefault();
      navButtons[next].focus();
    });
  });
  window.addEventListener('hashchange', () => showPage(location.hash.replace('#', ''), { focus: true }));

  $('sync-btn').addEventListener('click', sync);
  $('logout-btn').addEventListener('click', async () => {
    try {
      const res = await fetch('/auth/logout', { method: 'POST', headers: requestHeaders() });
      if (!res.ok) throw new Error(`Logout failed (${res.status})`);
      location.reload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('goals-toggle').addEventListener('click', async () => {
    const form = $('goals-form');
    const willOpen = form.classList.contains('hidden');
    form.classList.toggle('hidden', !willOpen);
    $('goals-toggle').textContent = willOpen ? 'Close' : 'Edit';
    $('goals-toggle').setAttribute('aria-expanded', String(willOpen));
    if (!willOpen) return;
    if (!state.goals) {
      try {
        renderGoals(await api('/api/goals'));
      } catch {}
    }
    fillGoalForm(state.goals);
    $('goal-height').focus();
  });
  $('goals-form').addEventListener('submit', saveGoals);
  $('lift-goal-add-btn').addEventListener('click', () => {
    const exercise = $('lift-goal-exercise').value.trim();
    const target = Number($('lift-goal-target').value);
    if (!exercise || !target) return;
    const rows = [...(state.goals?.goals?.liftGoals ?? []), { exercise, targetKg: fromDisplay(target), targetDate: $('lift-goal-date').value || null }];
    state.goals = state.goals ?? { goals: {} };
    state.goals.goals = { ...(state.goals.goals ?? {}), liftGoals: rows };
    renderLiftGoalRows(rows);
    $('lift-goal-exercise').value = '';
    $('lift-goal-target').value = '';
    $('lift-goal-date').value = '';
  });

  let exerciseTimer;
  $('exercise-search').addEventListener('input', (event) => {
    clearTimeout(exerciseTimer);
    exerciseTimer = setTimeout(() => {
      state.exQuery = event.target.value;
      state.exLimit = 60;
      renderExerciseCards();
    }, 180);
  });
  $('exercise-sort').addEventListener('change', (event) => {
    state.exSort = event.target.value;
    state.exLimit = 60;
    renderExerciseCards();
  });
  $('exercise-muscle').addEventListener('change', (event) => {
    state.exMuscle = event.target.value;
    state.exLimit = 60;
    renderExerciseCards();
  });
  $('balance-window').addEventListener('change', (event) => {
    state.balanceDays = Number(event.target.value);
    loadBalance();
  });
  $('measure-field').addEventListener('change', async (event) => {
    state.measureField = event.target.value;
    try {
      const progress = await api('/api/progress');
      renderMeasurementChart(progress);
      renderFieldStats();
    } catch {}
  });
  $('compare-days').addEventListener('change', async (event) => {
    state.compareDays = Number(event.target.value);
    try {
      renderProgressCompare(await api(`/api/compare?days=${state.compareDays}`));
    } catch {}
  });
  $('records-window').addEventListener('change', (event) => {
    state.recordsDays = Number(event.target.value);
    loadRecords();
  });
  $('analyze-btn').addEventListener('click', sendChat);
  $('ai-stop-btn').addEventListener('click', stopChat);
  $('test-key-btn').addEventListener('click', testKey);
  $('new-chat-btn').addEventListener('click', newChat);
  $('ai-prompt').addEventListener('keydown', (event) => {
    const finePointer = window.matchMedia?.('(pointer: fine)').matches;
    if (event.key === 'Enter' && !event.shiftKey && finePointer) {
      event.preventDefault();
      sendChat();
    }
  });
  $('prev-page').addEventListener('click', () => {
    state.page -= 1;
    loadWorkouts();
  });
  $('next-page').addEventListener('click', () => {
    state.page += 1;
    loadWorkouts();
  });
  let searchTimer;
  $('search').addEventListener('input', (event) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = event.target.value;
      state.page = 1;
      loadWorkouts();
    }, 280);
  });
  $('history-from').addEventListener('change', (event) => {
    state.from = event.target.value;
    state.page = 1;
    loadWorkouts();
  });
  $('history-to').addEventListener('change', (event) => {
    state.to = event.target.value;
    state.page = 1;
    loadWorkouts();
  });
}

async function init() {
  const authError = new URLSearchParams(location.search).get('auth_error');
  if (authError) {
    showToast(authError, 'error');
    history.replaceState(null, '', '/');
  }
  renderUnitButton();
  $('mistral-key').value = localStorage.getItem('hh_mistral_key') || '';
  const modelSelect = $('mistral-model');
  const savedModel = localStorage.getItem('hh_mistral_model');
  if (savedModel) {
    ensureModelOption(savedModel);
    modelSelect.value = savedModel;
  }
  modelSelect.addEventListener('change', () => localStorage.setItem('hh_mistral_model', modelSelect.value));

  bindEvents();

  let me;
  try {
    me = await api('/api/me');
  } catch {
    showLogin();
    return;
  }
  $('username').textContent = me.username || 'Hevy user';
  if (me.profilePic && isAllowedProfileImage(me.profilePic)) {
    $('avatar').src = me.profilePic;
    $('avatar').classList.remove('hidden');
    $('avatar-fallback').classList.add('hidden');
  }
  if (me.features) {
    $('key-in-session').checked = !!me.features.keyInSession;
    setServerKeyAvailable(!!me.features.keyInSession);
    if (me.features.units === 'lb' && !localStorage.getItem('hh_unit')) setUnit('lb', { silent: true });
    if (!me.features.writeEnabled) {
      const note = $('composition-note');
      if (note) note.title = 'Set HEVY_WRITE=1 to log measurements from here instead of the Hevy app.';
    }
  }
  if (me.syncStatus) setSyncStatus(me.syncStatus);
  $('app').classList.remove('hidden');
  $('login-view').classList.add('hidden');

  showPage(location.hash.replace('#', '') || 'home');
}

initInteractiveBackground();
init();
