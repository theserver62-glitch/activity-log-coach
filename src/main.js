import '@fontsource/manrope/latin-800.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import './styles.css';
import { coachAI, friendlyError } from './ai.js';
import { localDate, recentWorkouts, humanDate, humanizeDates, recoveryFacts, plannedWorkout, weekSummary, weekNext, WEEK_TARGETS, CONDITION, conditionReasons, splitPlan, planMeta, splitReason } from './brief.js';
import { delayedDeviceMessage } from './loading.js';
import { loadState, saveState, validWorkout, validCheckIn } from './store.js';

const $ = selector => document.querySelector(selector);
const state = loadState();
let deviceStatus = 'checking';
let downloading = false;
let activeRequest;
let requestNumber = 0;
let displayedSource;
let todayView = 'checkin';
// Screens beyond Today live at #week and #report, so the browser back button works.
const screenFor = hash => (hash === '#week' ? 'week' : hash === '#report' ? 'report' : undefined);
let screen = screenFor(globalThis.location?.hash);
let shownBrief;
let loggedId;
const titleCase = text => text.charAt(0).toUpperCase() + text.slice(1);
const energyLevels = ['low', 'okay', 'high'];

// Never interpolate user or model content as HTML.
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function persist() {
  if (!saveState(state)) {
    $('#storage-notice').textContent = 'Browser storage is full or blocked. Changes will last only in this tab.';
    $('#storage-notice').hidden = false;
  }
}

// Two screens. Today's box first asks ('checkin'), then shows the plan in the same place ('brief');
// This week ('week', URL #week) is its own screen, so the browser back button returns to Today.
function showView() {
  $('.workspace').setAttribute('data-view', screen ?? todayView);
}
function setToday(view) {
  todayView = view;
  showView();
}

function resetBrief(message) {
  requestNumber += 1;
  activeRequest?.abort();
  activeRequest = undefined;
  $('#get-brief').disabled = false;
  $('#get-brief span').textContent = "See today's plan";
  $('#brief-result').removeAttribute('aria-busy');
  displayedSource = undefined;
  shownBrief = undefined;
  loggedId = undefined;
  $('#done-row').hidden = true;
  renderSource();
  const placeholder = element('div', undefined, 'brief-placeholder');
  placeholder.append(element('p', 'Your plan appears here'), element('p', message ?? 'Your context changed. Press See today’s plan again when you’re ready.', 'secondary'));
  $('#brief-result').replaceChildren(placeholder);
  // Anything that clears the plan turns Today's box back into the question, where the button is.
  setToday('checkin');
  $('#checkin-status').textContent = message ?? '';
  $('#checkin-status').hidden = message === undefined;
}

function renderLogs() {
  const list = $('#workout-list');
  list.replaceChildren();
  const sorted = [...state.logs].sort((a, b) => b.date.localeCompare(a.date));
  for (const log of sorted) {
    const item = element('li', undefined, 'workout-item');
    const content = element('div', undefined, 'workout-content');
    content.append(element('h3', humanizeDates(log.title) || `${titleCase(log.type)} · ${log.bodyArea}`));
    const summary = element('p', undefined, 'secondary workout-summary');
    const time = element('time', humanDate(log.date));
    time.dateTime = log.date;
    summary.append(time, element('span', ` · ${log.minutes} min · RPE ${log.rpe}`));
    summary.append(element('span', ` · ${log.bodyArea}${log.sample ? ' · Sample data' : ''}`, 'sr-only'));
    content.append(summary);
    const remove = element('button', '×', 'delete-button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Delete ${humanizeDates(log.title) || log.type} (${humanDate(log.date)})`);
    remove.addEventListener('click', () => {
      const index = sorted.indexOf(log);
      state.logs = state.logs.filter(entry => entry.id !== log.id);
      persist(); renderLogs(); resetBrief();
      $('#log-status').textContent = 'Workout deleted.';
      const buttons = list.querySelectorAll('button');
      (buttons[Math.min(index, buttons.length - 1)] || $('#add-workout summary')).focus();
    });
    item.append(content, remove);
    list.append(item);
  }
  $('#sample-bar').hidden = !state.logs.some(log => log.sample);
  $('#empty-logs').hidden = state.logs.length > 0;
  renderWeek();
}

const SHORT_AREA = { legs: 'Legs', 'upper push': 'Push', 'upper pull': 'Pull', core: 'Core', 'full body': 'Full body' };
const shortName = log => SHORT_AREA[log.bodyArea] ?? titleCase(['run', 'ride', 'swim'].includes(log.type) ? log.type : 'cardio');

function meter(label, done, target, unit) {
  const row = element('div', undefined, 'meter');
  const bar = element('span', undefined, 'bar');
  const fill = element('i');
  fill.setAttribute('style', `width: ${Math.min(100, Math.round(done / target * 100))}%`);
  bar.setAttribute('aria-hidden', 'true');
  bar.append(fill);
  row.append(element('span', label, 'meter-label'), bar, element('span', progress(done, target, unit), 'meter-value'));
  return row;
}
const progress = (done, target, unit) => done >= target ? `${done} ${unit} ✓` : `${done} of ${target} ${unit}`;

// The week comes from code, not the model: counts, untrained areas and what to do next.
function renderWeek() {
  const today = localDate();
  const week = weekSummary(state.logs, today);
  const gaps = week.gaps.length ? `Not yet: ${week.gaps.join(', ')}` : 'Every area trained';
  $('#week-line').replaceChildren(...(week.workouts
    ? [`Strength ${progress(week.strengthDays, WEEK_TARGETS.strengthDays, 'days')}`, `Cardio ${progress(week.cardioMinutes, WEEK_TARGETS.cardioMinutes, 'min')}`, gaps].map(text => element('span', text))
    : [element('span', 'No workouts in the last 7 days. Open this week to add one.')]));
  const strip = $('#week-strip');
  strip.replaceChildren();
  for (let back = 6; back >= 0; back -= 1) {
    const date = new Date(`${today}T12:00:00`);
    date.setDate(date.getDate() - back);
    const day = localDate(date);
    const logs = state.logs.filter(log => log.date === day);
    const item = element('li', undefined, ['day', logs.length ? 'on' : '', logs.some(log => log.rpe >= 8) ? 'hard' : '', back === 0 ? 'today' : ''].filter(Boolean).join(' '));
    item.append(element('span', back === 0 ? 'Today' : new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(date), 'day-name'));
    if (logs.length) {
      item.append(element('b', shortName(logs[0]) + (logs.length > 1 ? ` +${logs.length - 1}` : '')));
      item.append(element('small', `${logs[0].minutes} min · RPE ${logs[0].rpe}`));
    }
    strip.append(item);
  }
  const meters = $('#week-meters');
  meters.replaceChildren(meter('Strength', week.strengthDays, WEEK_TARGETS.strengthDays, 'days'), meter('Cardio', week.cardioMinutes, WEEK_TARGETS.cardioMinutes, 'min'));
  const gapRow = element('div', undefined, 'meter');
  gapRow.append(element('span', 'Not yet', 'meter-label'), element('span', week.gaps.length ? week.gaps.map(titleCase).join(' · ') : 'Every area trained', 'meter-gaps'));
  meters.append(gapRow);
  // Next as icon items: area to train, cardio left, strength days left, when a hard area is ready.
  const next = weekNext(week, today);
  const items = next.startsWith('Next: ') ? next.slice(6, -1).split(' · ') : [next];
  const icon = text => /cardio/.test(text) ? 'i-cardio' : /strength/.test(text) ? 'i-hard' : /ready again/.test(text) ? 'i-time' : /^train /.test(text) ? 'i-target' : 'i-check';
  $('#week-next').replaceChildren(...items.map(text => element('li', text.charAt(0).toUpperCase() + text.slice(1), `ico ${icon(text)}`)));
  $('#week-next').setAttribute('aria-label', next);
}

function renderPrivacy() {
  $('#allow-cloud').checked = state.allowCloud;
  $('#config-notice').hidden = coachAI.cloudConfigured;
  $('#cloud-status').textContent = state.allowCloud ? (coachAI.cloudConfigured ? 'On' : 'Unavailable') : 'Off';
  $('#privacy-explanation').textContent = state.allowCloud && coachAI.cloudConfigured
    ? 'If local AI is unavailable, your last 7 days of workouts and today’s check-in may be sent to Google Gemini.'
    : 'Cloud is off. Your workouts and check-in stay on this device.';
}

function renderSource() {
  const local = displayedSource === 'on_device';
  $('#source-badge').textContent = displayedSource
    ? local ? '✓ On this device' : 'Cloud (Gemini)'
    : activeRequest ? '◌ Picking your workout'
      : deviceStatus === 'available' ? '✓ Ready on this device' : `◌ On-device model: ${deviceStatus}`;
  $('#source-help').textContent = local ? 'Your data stayed on this device.' : '';
  $('#source-help').hidden = !local;
  $('#brief-start').hidden = Boolean(displayedSource || activeRequest);
  if (!displayedSource) {
    $('#generation-meta').textContent = '';
    $('#generation-meta').hidden = true;
  }
}

function renderNetwork() {
  $('#network-status').hidden = navigator.onLine;
  $('#network-status').textContent = deviceStatus === 'available'
    ? 'You’re offline. Your downloaded on-device model can still pick today’s workout.'
    : 'You’re offline. Logging still works. Reconnect to download the on-device model or use cloud AI.';
}

async function refreshDevice() {
  deviceStatus = await coachAI.getDeviceStatus();
  coachAI.scheduleDeviceWarmup(deviceStatus);
  $('#device-status').textContent = `On-device model: ${deviceStatus}`;
  $('#download-area').hidden = downloading || !['downloadable', 'downloading'].includes(deviceStatus);
  $('#download-model').textContent = deviceStatus === 'downloading' ? 'Show model download progress' : 'Download on-device model';
  $('#download-model').disabled = !navigator.onLine;
  $('#device-help').textContent = deviceStatus === 'unavailable'
    ? 'Use a supported Chrome desktop browser for Gemini Nano, or allow cloud AI.'
    : deviceStatus === 'available' ? 'Ready here. Works without a connection.' : '';
  renderNetwork();
  renderSource();
}

function readCheckIn() {
  const form = new FormData($('#check-in-form'));
  return { date: localDate(), sleep: Number(form.get('sleep')), soreness: Number(form.get('soreness')), energy: energyLevels[Number(form.get('energy'))],
    notes: [...document.querySelectorAll('input[name="notes"]:checked')].map(input => input.value) };
}

function updateCheckIn() {
  const energy = titleCase(energyLevels[Number($('#energy').value)]);
  $('#energy-value').textContent = energy;
  $('#energy').setAttribute('aria-valuetext', energy);
  $('#sleep-value').textContent = `${$('#sleep').value} h`;
  $('#sleep').setAttribute('aria-valuetext', `${$('#sleep').value} hours`);
  $('#soreness-value').textContent = `${$('#soreness').value}/10`;
  $('#soreness').setAttribute('aria-valuetext', `${$('#soreness').value} out of 10`);
  const value = readCheckIn();
  if ($('#check-in-form').checkValidity() && validCheckIn(value)) { state.checkIn = value; persist(); }
}

function renderLoading() {
  displayedSource = undefined;
  renderSource();
  $('#brief-result').setAttribute('aria-busy', 'true');
  const loading = element('div', undefined, 'brief-loading');
  const message = element('p', 'Putting your day in perspective…', 'secondary');
  loading.append(message);
  for (const name of ['Today', 'Avoid', 'Meal']) {
    const row = element('div', undefined, 'skeleton-row');
    row.setAttribute('aria-hidden', 'true');
    row.append(element('span', name), element('span', '', 'skeleton'));
    loading.append(row);
  }
  $('#brief-result').replaceChildren(loading);
  return message;
}

function renderBrief(brief, elapsedMs) {
  const body = element('div', undefined, 'brief-content');
  const rows = element('dl', undefined, 'brief-rows');
  for (const [key, label] of [['today', 'Today'], ['avoid', 'Avoid'], ['meal', 'Meal']]) {
    const row = element('div', undefined, `brief-row ${key}`);
    const value = element('dd');
    if (key === 'today') {
      const { title, detail } = splitPlan(planMeta(brief.today).text);
      value.append(element('span', title, 'plan-title'));
      if (detail) value.append(element('span', detail, 'plan-detail'));
    } else {
      const { main, reason } = splitReason(brief[key]);
      value.append(element('span', main, 'row-main'));
      if (reason) value.append(element('span', reason, 'row-reason'));
    }
    row.append(element('dt', label), value);
    rows.append(row);
  }
  body.append(rows);
  // Time · effort · area under the headline: icon + text, read at a glance.
  const meta = planMeta(brief.today);
  const line = element('p', undefined, 'plan-meta');
  if (meta.minutes) line.append(element('span', meta.minutes, 'meta ico i-time'));
  if (meta.effort) {
    const [low, high] = meta.effort;
    const effort = element('span', undefined, 'meta');
    const cells = element('span', undefined, 'effort');
    cells.setAttribute('aria-hidden', 'true');
    for (let cell = 1; cell <= 10; cell++) cells.append(element('i', undefined, cell <= low ? 'on' : cell <= high ? 'part' : undefined));
    effort.append(cells, element('span', `Effort ${low === high ? low : `${low}–${high}`}/10`));
    line.append(effort);
  }
  if (meta.area) line.append(element('span', titleCase(meta.area), 'meta ico i-target'));
  if (line.children.length) body.append(line);
  if (brief.why) body.append(element('p', brief.why, 'brief-why'));
  if (brief.adjusted) body.append(element('p', 'Checked against your recovery facts.', 'secondary adjustment-note'));
  if (state.logs.some(log => log.sample)) body.append(element('p', 'Includes sample workouts.', 'secondary sample-footnote'));
  $('#brief-result').replaceChildren(body);
  shownBrief = brief;
  loggedId = undefined;
  $('#done-row').hidden = false;
  $('#log-open').hidden = false;
  $('#log-hint').hidden = false;
  $('#undo-done').hidden = true;
  $('#done-status').textContent = '';
  displayedSource = brief.inferenceSource;
  renderSource();
  $('#generation-meta').textContent = `${displayedSource === 'on_device' ? 'Made on this device' : 'Made in the cloud (Gemini)'} · ${(elapsedMs / 1000).toFixed(1)} s`;
  $('#generation-meta').hidden = false;
}

function renderError(error) {
  const body = element('div', undefined, 'brief-error');
  body.append(element('h3', 'Let’s try that again.'), element('p', friendlyError(error)));
  const retry = element('button', 'Try again', 'text-button');
  retry.type = 'button';
  retry.addEventListener('click', () => $('#check-in-form').requestSubmit());
  body.append(retry);
  if (!state.allowCloud && ['device', 'download'].includes(error.code)) {
    const enable = element('button', 'Allow cloud AI', 'secondary-button');
    enable.type = 'button';
    enable.addEventListener('click', () => {
      state.allowCloud = true; persist(); renderPrivacy();
      resetBrief(coachAI.cloudConfigured ? 'Cloud fallback is allowed. Press See today’s plan when you’re ready.' : 'Cloud fallback not configured. Add Firebase settings to enable it; on-device AI is still available on supported devices.');
      $('#get-brief').focus();
    });
    body.append(enable);
  }
  if (!coachAI.cloudConfigured) body.append(element('p', 'Cloud fallback not configured. See README for Firebase setup, or use a supported Chrome desktop device.', 'secondary'));
  $('#brief-result').replaceChildren(body);
}

$('#check-in-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (activeRequest) return;
  updateCheckIn();
  if (!validCheckIn(state.checkIn)) return;
  const { energy, sleep, soreness, notes } = state.checkIn;
  const count = recentWorkouts(state.logs).length;
  const facts = recoveryFacts(state.logs, state.checkIn, localDate());
  $('#condition-level').textContent = CONDITION[facts.readiness];
  const reasons = conditionReasons(state.checkIn, facts);
  $('#condition').setAttribute('data-level', facts.readiness);
  // At a glance: icon · label · value, then a check or a warning. Thresholds sit behind the ⓘ.
  $('#condition-facts').replaceChildren(...reasons.map(({ icon, label, value, ok }) => {
    const item = element('li', undefined, `fact ico i-${icon}${ok ? ' ok' : ''}`);
    item.append(element('span', label, 'lab'), element('span', value, 'val'), element('span', ok ? 'meets the bar' : 'holds you back today', 'sr-only'));
    return item;
  }));
  $('#condition-reasons').replaceChildren(...reasons.map(({ text, ok }) => element('li', ok ? `${text} ✓` : text, ok ? 'ok' : undefined)));
  $('#checkin-summary').textContent = `Same rules every day, set in code · RPE = effort, 1–10 · plan uses this${notes.length ? ', your notes' : ''} + your last 7 days (${count} workout${count === 1 ? '' : 's'})`;
  $('#checkin-status').hidden = true;
  $('#done-row').hidden = true;
  setToday('brief');
  $('#brief-title').focus();
  const id = ++requestNumber;
  activeRequest = new AbortController();
  $('#get-brief').disabled = true;
  $('#get-brief span').textContent = 'Planning today…';
  const loadingMessage = renderLoading();
  const signal = activeRequest.signal;
  let stopLoadingMessage;
  try {
    const startedAt = performance.now();
    const brief = await coachAI.generateBrief({
      logs: [...state.logs], checkIn: { ...state.checkIn }, today: localDate(), allowCloud: state.allowCloud, signal,
      onDeviceStart: () => {
        stopLoadingMessage = delayedDeviceMessage(text => {
          if (id === requestNumber) loadingMessage.textContent = text;
        }, { signal });
      },
    });
    const elapsedMs = performance.now() - startedAt;
    if (id === requestNumber) renderBrief(brief, elapsedMs);
  } catch (error) {
    if (id === requestNumber) renderError(error);
  } finally {
    stopLoadingMessage?.();
    if (id === requestNumber) {
      // Release any SDK-created Chrome session through its creation signal.
      activeRequest?.abort();
      activeRequest = undefined;
      $('#get-brief').disabled = false;
      $('#get-brief span').textContent = "See today's plan";
      $('#brief-result').removeAttribute('aria-busy');
      renderSource();
    }
    void refreshDevice();
  }
});

$('#check-in-form').addEventListener('input', event => {
  if (event.target.id === 'allow-cloud') return;
  updateCheckIn(); resetBrief();
});
$('#allow-cloud').addEventListener('change', event => {
  state.allowCloud = event.target.checked;
  persist(); renderPrivacy(); resetBrief('Privacy preference saved. Press See today’s plan again when you’re ready.');
});
$('#workout-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const log = { id: crypto.randomUUID(), type: data.get('type'), bodyArea: data.get('bodyArea'), minutes: Number(data.get('minutes')), rpe: Number(data.get('rpe')), date: data.get('date'), sample: false };
  if (!validWorkout(log) || log.date > localDate()) return;
  state.logs.push(log); persist(); renderLogs(); resetBrief();
  $('#add-workout').open = false;
  $('#add-workout summary').focus();
  $('#log-status').textContent = 'Workout saved in this browser.';
  event.currentTarget.reset(); $('#workout-date').value = localDate();
});
$('#clear-samples').addEventListener('click', () => {
  state.logs = state.logs.filter(log => !log.sample);
  persist(); renderLogs(); resetBrief('Sample data cleared. Add a workout so the pick fits you.');
  $('#log-status').textContent = 'Sample workouts cleared.';
  $('#add-workout').open = true; $('#workout-type').focus();
});
$('#edit-checkin').addEventListener('click', () => { setToday('checkin'); $('#check-in').focus(); });
// Logging closes the loop after training: the plan fills the sheet, the user corrects what they actually did,
// and the week updates at once. Tomorrow's plan reads this log, so minutes and effort are confirmed, not assumed.
let pendingLog;
function setLogMinutes(minutes) {
  pendingLog.minutes = Math.min(120, Math.max(5, Math.round(minutes / 5) * 5));
  $('#log-minutes').value = String(pendingLog.minutes);
  $('#log-minutes-value').textContent = `${pendingLog.minutes} min`;
}
function setLogEffort(rpe) {
  pendingLog.rpe = Math.min(10, Math.max(1, Math.round(rpe)));
  $('#log-rpe').value = String(pendingLog.rpe);
  $('#log-rpe-value').textContent = `${pendingLog.rpe}/10`;
}
$('#log-open').addEventListener('click', () => {
  if (!shownBrief || loggedId) return;
  const today = localDate();
  pendingLog = plannedWorkout(shownBrief.today, recoveryFacts(state.logs, state.checkIn, today), today);
  $('#log-what').textContent = pendingLog.title;
  setLogMinutes(pendingLog.minutes);
  setLogEffort(pendingLog.rpe);
  $('#log-sheet').showModal();
});
$('#log-minutes').addEventListener('input', () => setLogMinutes(Number($('#log-minutes').value)));
$('#log-rpe').addEventListener('input', () => setLogEffort(Number($('#log-rpe').value)));
$('#log-cancel').addEventListener('click', () => $('#log-sheet').close());
$('#log-done').addEventListener('click', () => {
  if (!pendingLog || loggedId) return;
  const log = { id: crypto.randomUUID(), ...pendingLog, sample: false };
  if (!validWorkout(log)) return;
  state.logs.push(log); loggedId = log.id;
  persist(); renderLogs();
  $('#log-sheet').close();
  $('#log-open').hidden = true;
  $('#log-hint').hidden = true;
  $('#undo-done').hidden = false;
  $('#done-status').textContent = `✓ Added to this week: ${log.title}, ${log.minutes} min, effort ${log.rpe}/10.`;
  $('#undo-done').focus();
});
$('#undo-done').addEventListener('click', () => {
  state.logs = state.logs.filter(log => log.id !== loggedId);
  loggedId = undefined;
  persist(); renderLogs();
  $('#undo-done').hidden = true;
  $('#log-open').hidden = false;
  $('#log-hint').hidden = false;
  $('#done-status').textContent = 'Removed from this week.';
  $('#log-open').focus();
});
$('#add-first').addEventListener('click', () => { $('#add-workout').open = true; $('#workout-type').focus(); });
$('#refresh-model').addEventListener('click', () => { void refreshDevice(); });
$('#download-model').addEventListener('click', async () => {
  downloading = true;
  $('#download-area').hidden = true;
  $('#download-progress-area').hidden = false;
  $('#download-status').textContent = 'Starting download…';
  $('#download-progress').value = 0;
  try {
    await coachAI.downloadDeviceModel(progress => {
      $('#download-progress').value = progress;
      $('#download-status').textContent = `Downloading model: ${Math.round(progress * 100)}%`;
      $('#device-status').textContent = 'On-device model: downloading';
    });
    $('#download-status').textContent = 'Download complete. Your on-device model is ready.';
  } catch {
    $('#download-status').textContent = 'The model could not download. Check Chrome support, free storage and your connection, then try again.';
  } finally { downloading = false; await refreshDevice(); }
});

// AI report: one model call over the last 7 days; four sections shown as vertical tabs.
const REPORT_TABS = ['overview', 'injury', 'direction', 'tryNext'];
let reportRequest;
function selectReportTab(key) {
  for (const tab of REPORT_TABS) {
    $(`#tab-${tab}`).setAttribute('aria-selected', String(tab === key));
    $(`#tab-${tab}`).setAttribute('tabindex', tab === key ? '0' : '-1');
    $(`#panel-${tab}`).hidden = tab !== key;
  }
}
for (const tab of REPORT_TABS) $(`#tab-${tab}`).addEventListener('click', () => selectReportTab(tab));
$('#make-report').addEventListener('click', async () => {
  if (reportRequest) return;
  const status = $('#report-status');
  status.hidden = false;
  if (!recentWorkouts(state.logs).length) { status.textContent = 'Log a workout first: the report reads your last 7 days.'; return; }
  reportRequest = new AbortController();
  $('#make-report').disabled = true;
  status.textContent = 'Reading your week… this can take about 10 seconds.';
  const started = performance.now();
  try {
    const report = await coachAI.generateReport({ logs: [...state.logs], checkIn: { ...state.checkIn }, today: localDate(), allowCloud: state.allowCloud, signal: reportRequest.signal });
    for (const key of REPORT_TABS) $(`#report-${key}`).replaceChildren(...report[key].map(item => element('li', item)));
    $('#report-meta').textContent = `${report.inferenceSource === 'on_device' ? 'Made on this device' : 'Made in the cloud (Gemini)'} · ${((performance.now() - started) / 1000).toFixed(1)} s · Not medical advice.`;
    selectReportTab('overview');
    $('#report-body').hidden = false;
    status.hidden = true;
    $('#make-report').textContent = 'Make it again';
  } catch (error) {
    status.textContent = friendlyError(error).replace('Today’s workout could not be created', 'The report could not be made');
  } finally {
    reportRequest = undefined;
    $('#make-report').disabled = false;
  }
});

window.addEventListener('hashchange', () => {
  screen = screenFor(globalThis.location?.hash);
  showView();
  // A new screen starts at the top, like any page; focus follows for screen readers.
  globalThis.scrollTo?.(0, 0);
  (screen ? $(`#${screen}`) : $('h1')).focus({ preventScroll: true });
});
for (const name of ['online', 'offline']) window.addEventListener(name, () => {
  if (name === 'offline' && activeRequest) resetBrief('Connection changed. Try again with your on-device model.');
  renderNetwork(); void refreshDevice();
});
window.addEventListener('focus', () => {
  $('#workout-date').max = localDate();
  renderLogs();
  void refreshDevice();
});

$('#today-date').textContent = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
$('#workout-date').value = localDate();
$('#workout-date').max = localDate();
$('#sleep').value = Math.min(10, Math.max(3, Math.round(state.checkIn.sleep * 2) / 2));
$('#soreness').value = state.checkIn.soreness;
$('#energy').value = energyLevels.indexOf(state.checkIn.energy);
for (const input of document.querySelectorAll('input[name="notes"]')) input.checked = state.checkIn.notes.includes(input.value);
$('#storage-notice').textContent = state.notice;
$('#storage-notice').hidden = !state.notice;
renderLogs(); renderPrivacy(); updateCheckIn(); renderNetwork(); showView();
if (state.logs.length && !recentWorkouts(state.logs).length) resetBrief('No workouts in the last 7 days. Add a recent workout, or get a pick based on today’s check-in.');
void refreshDevice();
