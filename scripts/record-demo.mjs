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
      Object.assign(dot.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transform: 'translate(-100px, -100px)' });
      document.documentElement.append(dot);
      const place = (x, y) => { dot.style.transform = `translate(${x - 4}px, ${y - 3}px)`; };
      addEventListener('mousemove', event => { dot.style.transition = 'none'; place(event.clientX, event.clientY); }, true);
      // One call moves the drawn pointer; the compositor animates it even while the page is busy.
      window.__glidePointer = (x, y, ms) => { dot.style.transition = `transform ${ms}ms cubic-bezier(.2, .7, .2, 1)`; place(x, y); };
      addEventListener('mousedown', event => {
        const ring = document.createElement('div');
        Object.assign(ring.style, { position: 'fixed', left: `${event.clientX - 18}px`, top: `${event.clientY - 18}px`, width: '36px', height: '36px', borderRadius: '50%',
          border: '3px solid #1A1D20', pointerEvents: 'none', zIndex: '2147483646', transition: 'transform .45s ease-out, opacity .45s ease-out' });
        document.documentElement.append(ring);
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
async function drag(page, slider, value) {
  await reveal(page, slider);
  const box = await slider.boundingBox();
  const { min, max, now } = await slider.evaluate(node => ({ min: Number(node.min), max: Number(node.max), now: Number(node.value) }));
  const x = v => box.x + 12 + (box.width - 24) * (v - min) / (max - min);
  const y = box.y + box.height / 2;
  await glide(page, x(now), y, 450);
  await pause(150);
  await page.mouse.down();
  await glide(page, x(value), y, 600);
  await page.mouse.up();
  const got = await slider.evaluate(node => Number(node.value));
  if (got !== value) throw new Error(`Slider ended at ${got}, expected ${value}.`);
  await pause(150);
}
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

try {
  context = await chromium.launchPersistentContext(tmpProfileDir, {
    channel: 'chrome', headless: false,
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
  await mark('I had no objective way to judge my condition, so I never knew how to plan a workout.');
  await holdScene(opening, 6);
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

  // Record: the sample week is already logged; This week shows what was trained and how hard.
  const logStart = seconds();
  await mark('It starts from your log: what you trained in the last 7 days, and how hard.');
  await cue(logStart, 0.4);
  await tap(page, page.getByRole('link', { name: 'Open this week ›' }));          // "This week shows"
  await page.locator('#week').waitFor({ state: 'visible' });
  await cue(logStart, 3.0);
  await point(page, page.locator('#week-strip .day.on').first(), 900);            // "what you trained"
  await cue(logStart, 4.4);
  await point(page, page.locator('#week-strip .day.hard').last(), 700);           // "and how hard"
  await cue(logStart, 5.6);
  await tap(page, page.getByRole('link', { name: '‹ Today' }));
  await page.locator('.today-box').waitFor({ state: 'visible' });
  await holdScene(logStart, 8);

  const localStart = seconds();
  await mark("Check in. Code turns it into today's condition with reasons, then Gemini Nano writes the plan on this device.");
  await cue(localStart, 0.2);
  await drag(page, page.locator('#sleep'), 6);                                    // "sleep"
  await drag(page, page.locator('#soreness'), 4);                                 // "soreness"
  await point(page, page.locator('#energy'), 600);                                // "energy" (Okay stays)
  await cue(localStart, 4.0);
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { dwell: 500 }); // condition shows on "here, Go easy"
  await cue(localStart, 8.0);
  await point(page, page.locator('.fact.i-sleep'), 700);                          // "six hours of sleep"
  await cue(localStart, 9.7);
  await point(page, page.locator('.fact.i-hard'), 600);                           // "legs trained hard yesterday"
  await planReady(page, 'Made on this device');
  await cue(localStart, 14.3);
  await point(page, page.locator('.plan-title'), 800);                            // "writes today's plan"
  await cue(localStart, 17.0);
  await point(page, page.locator('.brief-row.avoid dd'), 700);                    // "no hard legs"
  await holdScene(localStart, 19.8);

  // Close the loop: the plan becomes a log entry, and This week shows where the week goes next.
  const weekStart = seconds();
  await mark("Did it? One tap logs it. This week shows what's still missing, and that log shapes tomorrow's plan.");
  await tap(page, page.getByRole('button', { name: 'I did this workout' }), { ms: 600, dwell: 250 }); // "One tap logs it"
  await page.locator('#undo-done').waitFor({ state: 'visible' });
  await cue(weekStart, 1.4);
  await tap(page, page.getByRole('link', { name: 'Open this week ›' }));          // "This week now shows"
  await page.locator('#week').waitFor({ state: 'visible' });
  if ((await page.locator('#workout-list .workout-item').count()) !== 4) throw new Error('The logged workout is missing from This week.');
  await cue(weekStart, 3.6);
  await point(page, page.locator('#week-next li').first(), 700);                  // "core"
  await point(page, page.locator('#week-next li.i-cardio'), 600);                 // "and more cardio"
  await cue(weekStart, 7.3);
  await tap(page, page.getByRole('link', { name: '‹ Today' }));
  await page.locator('.today-box').waitFor({ state: 'visible' });
  await holdScene(weekStart, 8.8);

  const offlineStart = seconds();
  await context.setOffline(true);
  await page.locator('#network-status').waitFor({ state: 'visible' });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await mark('Your data stays on this device. Offline, it still plans: the model is already here.');
  await cue(offlineStart, 2.4);
  await point(page, page.locator('#network-status'), 800);                        // "with no internet"
  await cue(offlineStart, 3.5);
  await tap(page, page.getByRole('button', { name: 'Edit check-in' }), { ms: 700, dwell: 250 });
  await cue(offlineStart, 4.5);
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 600, dwell: 300 }); // "it still plans"
  await planReady(page, 'Made on this device');
  await point(page, page.locator('#generation-meta'), 800);                       // "the model is already here"
  await holdScene(offlineStart, 9);
  await context.setOffline(false);
  await page.locator('#network-status').waitFor({ state: 'hidden' });
  // Back at the top before the next line starts, so its first tap needs no scroll.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await pause(700);

  // A rough day: energy low and a note picked from the list, never typed. The verdict drops to Recover,
  // the second of the three conditions. Cues follow the ElevenLabs word timings at 1.1x; this line's voice starts 0.6 s late.
  const roughStart = seconds();
  await mark('Rough day? Recover. Notes are choices, never typed: nothing you write reaches the AI.');
  await tap(page, page.getByRole('button', { name: 'Edit check-in' }), { ms: 600, dwell: 200 }); // "Rough day?"
  await cue(roughStart, 1.0);
  await drag(page, page.locator('#energy'), 0);                                   // "Energy low"
  await tap(page, page.locator('#note-details > summary'), { ms: 500, dwell: 150 });
  await tap(page, page.getByLabel('Sore lower back'), { ms: 500, dwell: 200 });   // "a sore lower back"
  if (!(await page.getByLabel('Sore lower back').isChecked())) throw new Error('The note choice did not switch on.');
  await cue(roughStart, 5.2);
  await point(page, page.locator('.note-options'), 700);                          // "never typed"
  await cue(roughStart, 7.6);
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 600, dwell: 300 });
  if ((await page.locator('#condition-level').textContent()) !== 'Recover') throw new Error('Low energy did not give Recover.');
  await cue(roughStart, 10.6);
  await point(page, page.locator('#condition-level'), 600);                       // "drops to Recover"
  await planReady(page, 'Made on this device');
  await point(page, page.locator('.plan-title'), 700);                            // "rest, or an easy walk"
  await holdScene(roughStart, 15.0);

  // Navigate the same page so Playwright keeps all scenes in one video.
  const cloudStart = seconds();
  await mark('No on-device model? Cloud stays off until you allow it. Then Firebase AI Logic uses Gemini, protected by App Check.');
  const cloudUrl = new URL(url);
  cloudUrl.searchParams.set('nolocal', '1');
  await page.goto(cloudUrl.href, { waitUntil: 'domcontentloaded' });
  await page.mouse.move(pointer.x, pointer.y);
  await status(page, 'unavailable');
  await cue(cloudStart, 2.0);
  await tap(page, page.locator('#ai-settings > summary'), { ms: 800, dwell: 250 }); // "Here, that's simulated"
  await cue(cloudStart, 3.4);
  await point(page, page.locator('.toggle-track'), 600);                          // "Cloud stays off until you allow it"
  await cue(cloudStart, 5.4);
  await tap(page, page.locator('.toggle-track'), { ms: 200, dwell: 150 });        // "Once you do"
  if (!(await page.locator('#allow-cloud').isChecked())) throw new Error('Cloud fallback did not switch on.');
  await pause(600);
  await tap(page, page.locator('#ai-settings > summary'), { ms: 600, dwell: 200 });
  await tap(page, page.getByRole('button', { name: "See today's plan" }), { ms: 700, dwell: 300 }); // "Firebase AI Logic sends the request"
  await planReady(page, 'Made in the cloud');
  await cue(cloudStart, 10.5);
  await point(page, page.locator('#generation-meta'), 800);                       // "the plan says it was made in the cloud"
  await holdScene(cloudStart, 14.4);

  const endStart = seconds();
  await mark('Record, analyze, recommend. On-device first, cloud only with your consent.');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await slide(page, 1180, 640, 900);
  await holdScene(endStart, 6);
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
