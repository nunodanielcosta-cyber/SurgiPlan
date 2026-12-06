// Teste de fumo: IA com vários modelos + adenopatias. Uso: node scripts/e2e-multi.cjs <pasta-dicom> <pasta-modelos> <pasta-capturas> <ids,separados> <z0> <z1>
// IA com vários modelos + deteção assistida de adenopatias numa TAC real
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, modelsDir, out, idsArg, z0, z1] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const t = Date.now();
  const log = (...a) => console.log(`[${Math.round((Date.now() - t) / 1000)} s]`, ...a);
  await page.goto('http://localhost:4173/?todas');
  await page.setInputFiles('#in-files', fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden') && window.surgiplan.viewer.patient.children.filter(c=>c.isMesh).length >= 4; }, null, { timeout: 600000 });
  log('TAC carregada');
  await page.click('#ai-panel summary');
  const ids = idsArg.split(',');
  await page.setInputFiles('#ai-file', ids.map((id) => path.join(modelsDir, id + '.onnx')));
  await page.waitForFunction((n) => document.querySelectorAll('#ai-models .ok').length >= n, ids.length, { timeout: 300000 });
  log('modelos carregados');

  // seleção direta pelos ids
  await page.evaluate((ids) => { const t = window.surgiplan.aiTool; t.selected = new Set(ids); t.render(); }, ids);
  await page.selectOption('#ai-backend', 'wasm');
  await page.fill('#ai-z0', z0); await page.fill('#ai-z1', z1); await page.dispatchEvent('#ai-z1', 'input');
  log('estimativa:', await page.textContent('#ai-est'));
  await page.click('#ai-run');
  let last = '';
  for (let i = 0; i < 400; i++) {
    const st = await page.textContent('#ai-pstat');
    if (st !== last && /a carregar|Concluído|erro|Cancel/i.test(st)) log(st);
    last = st;
    if (/Concluído|Cancelado/.test(st)) break;
    await page.waitForTimeout(5000);
  }
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 300000 });
  log('estruturas:', await page.evaluate(() => window.surgiplan.state.structDefs.map((d) => d.name + (d.critical ? '⚠' : '')).join(', ')));
  // adenopatias
  await page.click('#ln-panel summary');
  await page.fill('#ln-z0', z0); await page.fill('#ln-z1', z1);
  await page.click('#ln-run');
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 300000 });
  await page.waitForTimeout(1000);
  log('candidatos:', (await page.textContent('#ln-list')).replace(/\s+/g, ' ').slice(0, 900));
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; s.defs[0].opacity = 0.12; v.updateLabel(s.defs[0]); for (const i of [1, 2, 4]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } s.defs[3].opacity = 0.5; v.updateLabel(s.defs[3]); });
  await page.click('#view-buttons button[data-view="anterior"]'); await page.waitForTimeout(800);
  await page.screenshot({ path: out + '/multi-01.png' });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(800);
  await page.screenshot({ path: out + '/multi-02.png' });
  log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
