// Teste de fumo: relatório de via aérea e registo de desfechos (fantoma). Uso: node scripts/e2e-airway.cjs <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
  const page = await context.newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });
  await page.click('#aw-run');
  await page.waitForTimeout(800);
  console.log('report:', (await page.textContent('#aw-report')).replace(/\s+/g, ' ').slice(0, 900));
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; s.defs[0].opacity = 0.18; v.updateLabel(s.defs[0]); for (const i of [1, 2]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(700);
  await page.evaluate(() => document.getElementById('aw-report').scrollIntoView());
  await page.screenshot({ path: out + '/aw-01.png' });
  // registo
  await page.click('#aw-report ~ details:not(#tq-box) summary');
  await page.selectOption('#aw-cormack', '3');
  await page.selectOption('#aw-difficult', 'sim');
  await page.selectOption('#aw-technique', 'fibroscopia acordado');
  await page.selectOption('#aw-tracheostomy', 'eletiva');
  await page.click('#aw-save');
  console.log('count:', await page.textContent('#aw-count'));
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#aw-csv')]);
  await d.saveAs(out + '/registo.csv');
  console.log(fs.readFileSync(out + '/registo.csv', 'utf8').slice(0, 600));
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
