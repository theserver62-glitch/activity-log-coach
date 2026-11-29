// Title and end cards for the demo video, drawn with the app's own fonts and tokens (1280x820, caption band left empty
// so it stays put through the crossfade). Layout from the 11/30 design review: left edge on the app's content column,
// kicker -> headline -> one line, and the app's three-cell condition meter on the title card.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './demo-media.mjs';

const fontFile = file => pathToFileURL(path.join(ROOT, 'node_modules', '@fontsource', file)).href;
const STYLE = `
@font-face { font-family: Manrope; font-weight: 800; src: url("${fontFile('manrope/files/manrope-latin-800-normal.woff2')}") format("woff2"); }
@font-face { font-family: "IBM Plex Sans"; font-weight: 400; src: url("${fontFile('ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2')}") format("woff2"); }
@font-face { font-family: "IBM Plex Sans"; font-weight: 600; src: url("${fontFile('ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2')}") format("woff2"); }
* { margin: 0; box-sizing: border-box; }
body { width: 1280px; height: 820px; overflow: hidden; position: relative; background: #F2F3F4; color: #1A1D20; font-family: "IBM Plex Sans"; }
.band { position: absolute; left: 0; top: 720px; width: 1280px; height: 100px; background: #1A1D20; }
.col { position: absolute; left: 153px; top: 0; width: 980px; height: 720px; display: flex; flex-direction: column; justify-content: center; }
.rule { width: 48px; height: 6px; margin-bottom: 24px; background: #C6F135; }
.kicker { margin-bottom: 12px; font: 600 16px/1.4 "IBM Plex Sans"; letter-spacing: .12em; text-transform: uppercase; color: #565C63; }
.head { font: 800 64px/1.15 Manrope; letter-spacing: -.035em; }
.sub { margin-top: 20px; font: 400 26px/1.45 "IBM Plex Sans"; color: #565C63; }
.meter { display: grid; grid-template-columns: repeat(3, 112px); gap: 8px; margin-top: 40px; }
.meter i { display: block; height: 8px; border-radius: 4px; }
.meter span { display: block; margin-top: 8px; font: 600 16px/1.4 "IBM Plex Sans"; color: #565C63; }
.tech { margin-top: 28px; font: 400 22px/1.5 "IBM Plex Sans"; color: #565C63; }
.url { margin-top: 4px; font: 600 20px/1.5 "IBM Plex Sans"; }`;

export const CARDS = {
  title: `<div class="col"><div class="kicker">Activity Log Coach</div><div class="head">Know how hard to train today.</div>
    <div class="sub">Your workout log + how you feel → today’s condition and plan.</div>
    <div class="meter"><div><i style="background:#D64545"></i><span>Recover</span></div><div><i style="background:#E8A317"></i><span>Go easy</span></div><div><i style="background:#9BC21F"></i><span>Ready</span></div></div></div>`,
  end: `<div class="col"><div class="rule"></div><div class="kicker">Activity Log Coach</div><div class="head">On-device first.<br>Cloud only with consent.</div>
    <div class="tech">Gemini Nano in Chrome · Firebase AI Logic · App Check</div><div class="url">theserver62-glitch.github.io/activity-log-coach</div></div>`,
};

// Writes title.png and end.png into outputDir. Fails if a font did not load, so the cards never fall back to a system face.
export async function renderCards(outputDir) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1 });
    for (const [name, body] of Object.entries(CARDS)) {
      const html = path.join(outputDir, `${name}-card.html`);
      await writeFile(html, `<!doctype html><meta charset="utf-8"><style>${STYLE}</style>${body}<div class="band"></div>`);
      await page.goto(pathToFileURL(html).href);
      const loaded = await page.evaluate(async () => {
        await Promise.all([...document.fonts].map(face => face.load().catch(() => face)));
        return [...document.fonts].every(face => face.status === 'loaded');
      });
      if (!loaded) throw new Error(`A card font did not load (${name}). Run npm install.`);
      await page.screenshot({ path: path.join(outputDir, `${name}.png`) });
    }
  } finally {
    await browser.close();
  }
}
