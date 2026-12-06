// Carrega uma série DICOM real (pasta) na app e tira capturas. Uso: node scripts/e2e-real-ct.cjs <pasta-dicom> <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, out] = [process.argv[2], process.argv[3]];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?todas');
  const files = fs.readdirSync(dir).map((f) => path.join(dir, f));
  const t0 = Date.now();
  await page.setInputFiles('#in-files', files);
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden') && window.surgiplan.viewer.patient.children.filter(c=>c.isMesh).length >= 4; }, null, { timeout: 600000 });
  console.log('real CT loaded+segmented+meshed in', Date.now() - t0, 'ms');
  console.log((await page.textContent('#vol-info')));
  console.log(await page.evaluate(() => [...document.querySelectorAll('.layer')].map(l => l.querySelector('.name').textContent).join(' | ')));
  await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/real-01.png' });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/real-02.png' });
  await page.evaluate(() => { const s = window.surgiplan.state; s.defs[0].opacity = 0.2; window.surgiplan.viewer.updateLabel(s.defs[0]); s.defs[1].visible=false; window.surgiplan.viewer.updateLabel(s.defs[1]); s.defs[2].opacity=0.3; window.surgiplan.viewer.updateLabel(s.defs[2]); });
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/real-03.png' });
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
