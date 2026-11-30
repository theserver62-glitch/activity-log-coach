import { mkdir, mkdtemp, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { ROOT, DEMO, preparePlaywrightVideo } from './demo-media.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/record-demo.mjs [http://localhost:5173/]\nRun outside the sandbox, with real Chrome, Nano support, and configured Firebase/App Check.');
  process.exit(0);
}
const url = new URL(process.argv[2] || 'http://localhost:5173/');
if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Use an http(s) app URL.');
process.chdir(ROOT);
const rawDir = path.join(DEMO, 'raw');
await mkdir(rawDir, { recursive: true });
if ((await readdir(rawDir)).some(name => name.endsWith('.webm'))) {
  throw new Error('demo/raw already contains a recording. Move that folder and demo/timeline.json aside before a new take.');
}
await preparePlaywrightVideo();
const { chromium } = await import('playwright-core');
// DEMO_PROFILE reuses a profile that already holds Gemini Nano (about 4 GB), so takes skip the download.
const tmpProfileDir = process.env.DEMO_PROFILE || await mkdtemp(path.join(DEMO, '.chrome-profile-'));
const timeline = [];
const timelinePath = path.join(DEMO, 'timeline.json');
const raw = path.join(rawDir, '00-demo.webm');
let context;
let video;
let startedAt;
let completed = false;
let failure;
const seconds = () => startedAt === undefined ? 0 : (Date.now() - startedAt) / 1000;
async function mark(caption = '', fields = {}) {
  const event = { t: Number(seconds().toFixed(3)), caption, ...fields };
  timeline.push(event);
  await writeFile(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  if (caption) console.log(`[${event.t.toFixed(1)}s] ${caption}`);
}
async function holdScene(start, minimumSeconds) {
  await pause(Math.max(0, (minimumSeconds - (seconds() - start)) * 1000));
}
// Narration for a scene starts 0.3 s after its caption; cue(start, s) waits until s seconds into that line.
// Offsets come from the ElevenLabs line lengths (see the narration script), so actions land on the words.
async function cue(start, s) {
  const late = seconds() - (start + 0.3 + s);
  if (late > 0.3) console.log(`  cue ${s}s reached ${late.toFixed(1)} s late`);
  await holdScene(start, 0.3 + s);
}

// A visible pointer: the recording has no system cursor, so viewers could not see what was clicked.
let pointer = { x: 1180, y: 640 };
async function installPointer(page) {
  await page.addInitScript(() => {
    const install = () => {
      if (document.getElementById('demo-pointer')) return;
      const dot = document.createElement('div');
      dot.id = 'demo-pointer';
      dot.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2.5l6.5 18 2.6-7.4 7.4-2.6z" fill="#1A1D20" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      // A manual popover sits in the top layer; re-showing it after a dialog opens keeps it above the modal sheet.
      dot.setAttribute('popover', 'manual');
      Object.assign(dot.style, { position: 'fixed', inset: 'auto', left: '0', top: '0', margin: '0', padding: '0', border: '0', background: 'transparent',
        overflow: 'visible', width: '26px', height: '26px', zIndex: '2147483647', pointerEvents: 'none', transform: 'translate(-100px, -100px)' });
      document.documentElement.append(dot);
      dot.showPopover();
      new MutationObserver(records => {
        if (records.some(r => r.target.tagName === 'DIALOG' && r.target.open)) { dot.hidePopover(); dot.showPopover(); }
      }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
      const place = (x, y) => { dot.style.transform = `translate(${x - 4}px, ${y - 3}px)`; };
      addEventListener('mousemove', event => { dot.style.transition = 'none'; place(event.clientX, event.clientY); }, true);
      // One call moves the drawn pointer; the compositor animates it even while the page is busy.
      window.__glidePointer = (x, y, ms) => { dot.style.transition = `transform ${ms}ms cubic-bezier(.2, .7, .2, 1)`; place(x, y); };
      addEventListener('mousedown', event => {
        const ring = document.createElement('div');
        Object.assign(ring.style, { position: 'fixed', left: `${event.clientX - 18}px`, top: `${event.clientY - 18}px`, width: '36px', height: '36px', borderRadius: '50%',
          border: '3px solid #1A1D20', pointerEvents: 'none', zIndex: '2147483646', transition: 'transform .45s ease-out, opacity .45s ease-out' });
        (document.querySelector('dialog[open]') ?? document.documentElement).append(ring);
        requestAnimationFrame(() => { ring.style.transform = 'scale(1.7)'; ring.style.opacity = '0'; });
        setTimeout(() => ring.remove(), 500);
      }, true);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
  });
}
// Point at a target: the drawn pointer glides by CSS in one call, then one real move lands for hover.
// Stepping the real mouse drifted seconds behind the voice, because each move waits on a busy page.
async function slide(page, x, y, ms = 750) {
  const began = seconds();
  await page.evaluate(([px, py, pms]) => window.__glidePointer?.(px, py, pms), [x, y, ms]);
  await pause(ms);
  await page.mouse.move(x, y);
  pointer = { x, y };
  const late = seconds() - began - ms / 1000;
  if (late > 0.3) console.log(`  pointer move ran ${late.toFixed(1)} s long`);
}
// Drag needs real, continuous moves so the slider follows. Timed by the clock, not by step count.
async function glide(page, x, y, ms = 750) {
  const from = { ...pointer };
  const began = Date.now();
  for (;;) {
    const progress = Math.min(1, (Date.now() - began) / ms);
    const eased = 1 - (1 - progress) ** 3;
    await page.mouse.move(from.x + (x - from.x) * eased, from.y + (y - from.y) * eased);
    if (progress === 1) break;
    await pause(15);
  }
  pointer = { x, y };
}
async function reveal(page, locator) {
  const inView = await locator.evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight - 16; });
  if (!inView) {
    await locator.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await pause(800);
  }
}
async function point(page, locator, ms) {
  await reveal(page, locator);
  const box = await locator.boundingBox();
  if (!box) throw new Error('A demo target is not on screen.');
  await slide(page, box.x + Math.min(box.width / 2, 120), box.y + box.height / 2, ms);
}
async function tap(page, locator, { ms = 750, dwell = 350 } = {}) {
  console.log(`  [${seconds().toFixed(1)}s] tap ${locator}`);
  await point(page, locator, ms);
  await pause(dwell);
  await page.mouse.down();
  await pause(110);
  await page.mouse.up();
  await pause(250);
}
// Drag a range thumb to a value, slowly, the way a person sets it.
async function drag(page, slider, value, { settleMs = 450, glideMs = 600 } = {}) {
  await reveal(page, slider);
  const box = await slider.boundingBox();
  const { min, max, now } = await slider.evaluate(node => ({ min: Number(node.min), max: Number(node.max), now: Number(node.value) }));
  const x = v => box.x + 12 + (box.width - 24) * (v - min) / (max - min);
  const y = box.y + box.height / 2;
  await glide(page, x(now), y, settleMs);
  await pause(settleMs < 450 ? 80 : 150);
  await page.mouse.down();
  await glide(page, x(value), y, glideMs);
  await page.mouse.up();
  const got = await slider.evaluate(node => Number(node.value));
  if (got !== value) throw new Error(`Slider ended at ${got}, expected ${value}.`);
  await pause(150);
}
// Quicker hand for scenes whose lines move fast.
const FAST = { settleMs: 260, glideMs: 380 };
// The app has two views and folded panels; reach a control the way a person would.
async function show(page, selector) {
  const target = page.locator(selector);
  if (await target.evaluate(node => !!node.closest('#check-in')) && await page.locator('#edit-checkin').isVisible()) {
    await page.getByRole('button', { name: 'Edit check-in' }).click();
    await pause(800);
  }
  for (const panel of ['#ai-settings', '#note-details']) {
    if (await target.evaluate((node, id) => !!node.closest(id), panel)) await page.locator(`${panel} > summary`).evaluate(summary => { if (!summary.parentElement.open) summary.click(); });
  }
  await target.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await pause(700);
}
async function status(page, expected, timeout = 30000) {
  await page.waitForFunction(value => document.querySelector('#device-status')?.textContent === `On-device model: ${value}`,
    expected, { timeout });
}
// Wait for this submit to finish, then inspect the real source and any error. No requests or model replies are mocked.
async function planReady(page, source) {
  await page.waitForFunction(() => !document.querySelector('#get-brief').disabled, null, { timeout: 60000 });
  const error = page.locator('.brief-error');
  if (await error.isVisible()) throw new Error(await error.innerText());
  const meta = page.locator('#generation-meta');
  if (!(await meta.isVisible()) || !(await meta.innerText()).startsWith(source)) {
    throw new Error(`Expected ${source}; got ${await meta.textContent()}`);
  }
  await page.locator('.brief-content').waitFor({ state: 'visible' });
  console.log(`  [${seconds().toFixed(1)}s] plan ready (${source})`);
}
// The narration says Gemini Nano picks the exercises, so code wording in that plan means a retake.
async function requireModelWording(page) {
  if (await page.locator('.adjustment-note').count()) {
    throw new Error(`RETAKE: code wording replaced the on-device reply: ${await page.evaluate(() => window.__lastReply)}`);
  }
  console.log(`  plan: ${await page.locator('.plan-title').innerText()}`);
}

try {
  context = await chromium.launchPersistentContext(tmpProfileDir, {
    // DEMO_HEADLESS=1 records without a window (Gemini Nano runs in headless Chrome too).
    channel: 'chrome', headless: process.env.DEMO_HEADLESS === '1',
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    args: ['--force-device-scale-factor=1'],
    recordVideo: { dir: 'demo/raw', size: { width: 1280, height: 720 } },
    // Chrome's component updater must be allowed to download Gemini Nano.
    ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking', '--disable-field-trial-config'],
  });
  context.setDefaultTimeout(30000);
  const page = context.pages()[0] || await context.newPage();
  video = page.video();
  startedAt = Date.now();
  if (!video) throw new Error('Chrome did not create a video for this page.');
  await installPointer(page);
  await page.addInitScript(() => {
    if (new URLSearchParams(location.search).has('nolocal')) {
      Object.defineProperty(window, 'LanguageModel', { value: undefined, configurable: true });
    }
  });
  await page.addInitScript(() => {
    const model = window.LanguageModel;
    if (!model?.create) return;
    const create = model.create.bind(model);
    try {
      model.create = async (...args) => {
        const session = await create(...args);
        const prompt = session.prompt.bind(session);
        session.prompt = async (...input) => (window.__lastReply = await prompt(...input));
        return session;
      };
    } catch { /* Leave the model untouched if it cannot be wrapped. */ }
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  if (viewport.width !== 1280 || viewport.height !== 720) {
    throw new Error(`Expected a 1280x720 viewport; got ${viewport.width}x${viewport.height}. Check Windows display scaling.`);
  }
  await page.locator('.today-box').waitFor({ state: 'visible' });
  if (await page.locator('#config-notice').evaluate(node => !node.hidden)) {
    throw new Error('Cloud fallback is not configured. Set Firebase/App Check values and restart Vite before recording.');
  }
  // Start every take from the same sample week, whatever an earlier take logged.
  await page.evaluate(() => localStorage.removeItem('activity-log-coach.v1'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#workout-list .workout-item').length === 3);
  await page.locator('#ai-settings').evaluate(details => { details.open = true; });
  await page.locator('#allow-cloud').uncheck();
  await page.locator('#ai-settings').evaluate(details => { details.open = false; });
  // Open on a clean load: no settings panel or "preference saved" notice left from the setup above.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#workout-list .workout-item').length === 3);
  await page.mouse.move(pointer.x, pointer.y);
  await pause(500);
  const opening = seconds();
  await mark('I never knew how hard to train, so I built this.');
  await holdScene(opening, 9.0);
  await page.waitForFunction(() => /: (available|downloadable|downloading|unavailable)$/.test(document.querySelector('#device-status')?.textContent || ''));
  // textContent: the status sits inside the folded AI settings, where innerText is empty.
  const device = await page.locator('#device-status').textContent();
  if (/downloadable|downloading/.test(device)) {
    await mark('', { cutStart: true });
    await show(page, '#download-model');
    // A real Playwright click preserves transient user activation for create().
    await page.getByRole('button', { name: /Download on-device model|Show model download progress/ }).click();
    const progress = setInterval(() => console.log('Waiting for Chrome to finish the model download (maximum 5 minutes)…'), 15000);
    try { await status(page, 'available', 5 * 60 * 1000); } finally { clearInterval(progress); }
    await page.locator('#sleep').evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await mark('', { cutEnd: true });
  } else if (!device.endsWith(': available')) {
    throw new Error('Gemini Nano is unavailable in this fresh Chrome profile. Enable browser eligibility outside the sandbox, then retry.');
  }

  // Scenes follow the calm Miguel narration word timings (12/1) (voice starts 0.3 s after each caption; cue offsets are seconds into the line).
  // Record: the sample week is already logged; This week shows what was trained and how hard.
  const logStart = seconds();
  await mark('It starts from my log: 7 days of training, and how hard.');
  await cue(logStart, 0.0);
  await tap(page, page.getByRole('link', { name: 'Open this week ›' }));          // "my log"
  await page.locator('#week').waitFor({ state: 'visible' });
  await cue(logStart, 1.3);
  await point(page, page.locator('#week-strip .day.on').first(), 900);            // "Seven days of training"
  await cue(logStart, 2.7);
  await point(page, page.locator('#week-strip .day.hard').last(), 700);           // "how hard"
  await cue(logStart, 3.9);
  await tap(page, page.getByRole('link', { name: '‹ Today' }));
  await page.locator('.today-box').waitFor({ state: 'visible' });
  await holdScene(logStart, 6.0);

  const localStart = seconds();
  await mark("A 10-second check-in → today's condition from code. Gemini Nano picks the exercises on this device.");
  await cue(localStart, 2.0);
  await drag(page, page.locator('#sleep'), 6);                                    // "Sleep"
  await drag(page, page.locator('#soreness'), 4);                                 // "soreness"
  await point(page, page.locator('#energy'), 600);                                // "energy" (Okay stays)
  await cue(localStart, 6.0);
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 500, dwell: 200 }); // "The verdict: Go easy"
  await cue(localStart, 8.3);
  await point(page, page.locator('.fact.i-sleep'), 700);                          // "Six hours of sleep"
  await cue(localStart, 10.1);
  await point(page, page.locator('.fact.i-hard'), 600);                           // "I trained legs hard yesterday"
  await planReady(page, 'Made on this device');
  await requireModelWording(page);
  await cue(localStart, 15.3);
  await point(page, page.locator('.plan-title'), 700);                            // "picks my exercises"
  await cue(localStart, 19.4);
  await point(page, page.locator('.brief-row.avoid dd'), 700);                    // "no heavy legs"
  await holdScene(localStart, 21.8);

  // After training: the sheet opens prefilled from the plan; minutes and effort are corrected, then saved to This week.
  const weekStart = seconds();
  await mark("After training, I log what I actually did. This week shows what's still missing.");
  await tap(page, page.getByRole('button', { name: 'Log this workout' }), { ms: 700, dwell: 250 }); // "I log what I actually did"
  await page.locator('#log-sheet[open]').waitFor();
  await cue(weekStart, 2.6);
  await drag(page, page.locator('#log-minutes'), 25, FAST);                              // "The minutes"
  await cue(weekStart, 3.9);
  await drag(page, page.locator('#log-rpe'), 6, FAST);                                  // "how hard it really felt"
  await cue(weekStart, 5.0);
  await tap(page, page.getByRole('button', { name: 'Save to This week' }), { ms: 400, dwell: 150 });
  await page.locator('#undo-done').waitFor({ state: 'visible' });
  await cue(weekStart, 6.0);
  await tap(page, page.getByRole('link', { name: 'Open this week ›' }), { ms: 400, dwell: 100 });          // "this week shows"
  await page.locator('#week').waitFor({ state: 'visible' });
  if ((await page.locator('#workout-list .workout-item').count()) !== 4) throw new Error('The logged workout is missing from This week.');
  await cue(weekStart, 7.0);
  await point(page, page.locator('#week-next li').first(), 700);                  // "what's still missing"
  await point(page, page.locator('#week-next li.i-cardio'), 600);
  await cue(weekStart, 8.9);
  await tap(page, page.getByRole('link', { name: '‹ Today' }), { ms: 400, dwell: 100 });                   // "tomorrow's plan picks up from there"
  await page.locator('.today-box').waitFor({ state: 'visible' });
  await holdScene(weekStart, 11.6);

  const offlineStart = seconds();
  await context.setOffline(true);
  await page.locator('#network-status').waitFor({ state: 'visible' });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await mark('No internet? It still plans: the model runs on this laptop.');
  await cue(offlineStart, 0.0);
  await point(page, page.locator('#network-status'), 800);                        // "No internet?"
  await cue(offlineStart, 0.5);
  await tap(page, page.getByRole('button', { name: 'Edit check-in' }), { ms: 400, dwell: 100 });
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 400, dwell: 150 }); // "It still works"
  await planReady(page, 'Made on this device');
  await point(page, page.locator('#generation-meta'), 800);                       // "so my check-in never leaves it"
  await holdScene(offlineStart, 8.6);
  await context.setOffline(false);
  await page.locator('#network-status').waitFor({ state: 'hidden' });
  // Back at the top before the next line starts, so its first tap needs no scroll.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await pause(700);

  // A rough day: energy low and a note picked from the list, never typed. Recover, the second of the three conditions.
  const roughStart = seconds();
  await mark('Rough day? Recover. Notes are checkboxes, never typed: nothing you write reaches the AI.');
  await tap(page, page.getByRole('button', { name: 'Edit check-in' }), { ms: 600, dwell: 200 }); // "Rough day?"
  await cue(roughStart, 0.6);
  await drag(page, page.locator('#energy'), 0);                                   // "Energy low"
  await tap(page, page.locator('#note-details > summary'), { ms: 500, dwell: 150 });
  await tap(page, page.getByLabel('Sore lower back'), { ms: 500, dwell: 200 });   // "I just tick a box"
  if (!(await page.getByLabel('Sore lower back').isChecked())) throw new Error('The note choice did not switch on.');
  await cue(roughStart, 4.7);
  await point(page, page.locator('.note-options'), 700);                          // "No typing at all"
  await cue(roughStart, 8.9);
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 600, dwell: 300 }); // "The verdict"
  if ((await page.locator('#condition-level').textContent()) !== 'Recover') throw new Error('Low energy did not give Recover.');
  await cue(roughStart, 9.9);
  await point(page, page.locator('#condition-level'), 600);                       // "Recover"
  await planReady(page, 'Made on this device');
  await point(page, page.locator('.plan-title'), 700);                            // "Rest, or an easy walk"
  await holdScene(roughStart, 15.0);
  await page.locator('#open-week').evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  await pause(700);

  // A great day once the sample week's hard leg day is gone: Ready to train, the third condition.
  const readyStart = seconds();
  await mark("Clear the sample week's hard leg day, then a great check-in → Ready to train.");
  await tap(page, page.getByRole('link', { name: 'Open this week ›' }), { ms: 400, dwell: 100 }); // "And a great day?"
  await page.locator('#week').waitFor({ state: 'visible' });
  await cue(readyStart, 0.9);
  await tap(page, page.getByRole('button', { name: 'Clear samples' }), { ms: 400, dwell: 100 }); // "I clear the sample week"
  if ((await page.locator('#workout-list .workout-item').count()) !== 1) throw new Error('Clearing samples did not keep only the logged workout.');
  await cue(readyStart, 2.6);
  await point(page, page.locator('#workout-list .workout-item').first(), 500);   // "so no hard session"
  await cue(readyStart, 3.4);
  await tap(page, page.getByRole('link', { name: '‹ Today' }), { ms: 400, dwell: 100 }); // "holds me back"
  await page.locator('#check-in').waitFor({ state: 'visible' });
  if (!(await page.locator('#note-details').evaluate(details => details.open))) await tap(page, page.locator('#note-details > summary'), { ms: 400, dwell: 100 });
  await tap(page, page.getByLabel('Sore lower back'), { ms: 350, dwell: 80 });
  if (await page.getByLabel('Sore lower back').isChecked()) throw new Error('The note choice did not switch off.');
  await cue(readyStart, 4.9);
  await drag(page, page.locator('#sleep'), 8, FAST);                                    // "Eight hours of sleep"
  await cue(readyStart, 6.6);
  await drag(page, page.locator('#soreness'), 0, FAST);                                 // "zero soreness"
  await cue(readyStart, 8.1);
  await drag(page, page.locator('#energy'), 2, FAST);                                   // "full energy"
  await cue(readyStart, 9.4);
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 400, dwell: 150 }); // "The verdict"
  if ((await page.locator('#condition-level').textContent()) !== 'Ready to train') throw new Error('A great check-in did not give Ready to train.');
  await cue(readyStart, 10.3);
  await point(page, page.locator('#condition-level'), 600);                       // "Ready to train!"
  await planReady(page, 'Made on this device');
  await requireModelWording(page);
  await cue(readyStart, 11.3);
  await point(page, page.locator('.plan-title'), 700);                            // "Thirty minutes of legs"
  await holdScene(readyStart, 16.0);

  // AI report: a deeper read of the week. The model's writing time is cut from the video, like the download wait.
  const reportStart = seconds();
  await mark('Want to go deeper? The AI report reads the whole week, on this laptop.');
  await tap(page, page.getByRole('link', { name: 'Open this week ›' }), { ms: 500, dwell: 150 }); // "Want to go deeper?"
  await page.locator('#week').waitFor({ state: 'visible' });
  await cue(reportStart, 0.6);
  await tap(page, page.getByRole('link', { name: 'Open AI report ›' }), { ms: 500, dwell: 150 }); // "The AI report"
  await page.locator('#report').waitFor({ state: 'visible' });
  await cue(reportStart, 2.0);
  await tap(page, page.getByRole('button', { name: 'Make my AI report' }), { ms: 500, dwell: 200 }); // "reads my whole week"
  await holdScene(reportStart, 5.4);
  await mark('', { cutStart: true });
  await page.waitForFunction(() => !document.querySelector('#make-report').disabled, null, { timeout: 120000 });
  if (await page.locator('#report-status').isVisible()) throw new Error(`RETAKE: the report failed: ${await page.locator('#report-status').innerText()}`);
  if (!(await page.locator('#report-meta').innerText()).startsWith('Made on this device')) throw new Error('The report was not made on this device.');
  await pause(400);
  await mark('', { cutEnd: true });
  const sectionsStart = seconds();
  await mark('Overview, injury watch, direction and new exercises: written by AI; code removes medical claims.');
  await cue(sectionsStart, 0.6);
  await point(page, page.locator('#report-overview li').first(), 600);            // "how my week went"
  await cue(sectionsStart, 2.2);
  await tap(page, page.getByRole('tab', { name: 'Injury watch' }), { ms: 400, dwell: 100 }); // "what could get me hurt"
  await cue(sectionsStart, 3.7);
  await tap(page, page.getByRole('tab', { name: 'Direction' }), { ms: 400, dwell: 100 });    // "where to go next"
  await cue(sectionsStart, 4.9);
  await tap(page, page.getByRole('tab', { name: 'Try next' }), { ms: 400, dwell: 100 });     // "new moves to try"
  await cue(sectionsStart, 8.5);
  await point(page, page.locator('#report > p.secondary').first(), 700);          // "code removes anything medical"
  await holdScene(sectionsStart, 11.7);

  // Navigate the same page so Playwright keeps all scenes in one video.
  const cloudStart = seconds();
  await mark('No on-device model? Cloud stays off until you allow it. Then Firebase AI Logic uses Gemini, protected by App Check.');
  const cloudUrl = new URL(url);
  cloudUrl.searchParams.set('nolocal', '1');
  await page.goto(cloudUrl.href, { waitUntil: 'domcontentloaded' });
  await page.mouse.move(pointer.x, pointer.y);
  await status(page, 'unavailable');
  await cue(cloudStart, 1.0);
  await tap(page, page.locator('#ai-settings > summary'), { ms: 800, dwell: 250 }); // "in your browser?"
  await cue(cloudStart, 2.6);
  await point(page, page.locator('.toggle-track'), 600);                          // "Cloud stays off until you say yes"
  await cue(cloudStart, 4.7);
  await tap(page, page.locator('.toggle-track'), { ms: 200, dwell: 150 });        // "Flip it on"
  if (!(await page.locator('#allow-cloud').isChecked())) throw new Error('Cloud fallback did not switch on.');
  await pause(600);
  await tap(page, page.locator('#ai-settings > summary'), { ms: 600, dwell: 200 });
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 700, dwell: 300 }); // "Firebase AI Logic sends it"
  await planReady(page, 'Made in the cloud');
  await cue(cloudStart, 9.6);
  await point(page, page.locator('#generation-meta'), 800);                       // "to Gemini in the cloud"
  await holdScene(cloudStart, 13.5);

  const endStart = seconds();
  await mark('On-device first. Cloud only with your consent.');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await slide(page, 1180, 640, 900);
  await holdScene(endStart, 4.0);
  await mark('', { end: true });
  completed = true;
} catch (error) {
  failure = error;
  await mark('', { failed: true, message: error.message });
} finally {
  try {
    await context?.close(); // Flush the recording, including a partially failed take.
  } catch (error) { failure ||= error; }
  if (video) {
    try {
      await rename(await video.path(), raw);
      console.log(`Raw video: ${raw}`);
    } catch (error) { failure ||= error; }
  }
  console.log(`Timeline: ${timelinePath}`);
  console.log(`Profile retained for inspection: ${tmpProfileDir}`);
}

if (!completed || failure) throw failure || new Error('Recording did not finish.');
