// Teste de fumo: IA no navegador. Uso: node scripts/e2e-ai.cjs <pasta-dicom> <modelo.onnx> <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, model, out] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?todas');
  await page.setInputFiles('#in-files', fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden') && window.surgiplan.viewer.patient.children.filter(c=>c.isMesh).length >= 4; }, null, { timeout: 600000 });
  await page.click('#ai-panel summary');
  await page.setInputFiles('#ai-file', model);
  await page.waitForTimeout(3000);
  console.log('status:', (await page.textContent('#ai-status')).trim());
  await page.selectOption('#ai-backend', 'wasm');
  await page.fill('#ai-z0', '-560'); await page.fill('#ai-z1', '-520'); await page.dispatchEvent('#ai-z1', 'input');
  console.log('estimate:', await page.textContent('#ai-est'));
  const t0 = Date.now();
  await page.click('#ai-run');
  for (let i = 0; i < 120; i++) {
    const st = await page.evaluate(() => [document.getElementById('ai-pstat').textContent, document.getElementById('busy-msg').textContent, document.getElementById('toast').textContent].join(' | '));
    console.log(`[${Math.round((Date.now() - t0) / 1000)} s]`, st, errors.slice(-2).join(' / '));
    if (/Concluído|cancel|Erro|não|IA:/i.test(st.split(' | ')[0]) && !/janela/.test(st.split(' | ')[0])) break;
    await page.waitForTimeout(15000);
  }
  console.log('ai done in', Math.round((Date.now() - t0) / 1000), 's ·', await page.textContent('#ai-pstat'));
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 300000 });
  await page.waitForTimeout(800);
  console.log('structs:', await page.evaluate(() => window.surgiplan.state.structDefs.map((d) => `${d.name}${d.critical ? '⚠' : ''}`).join(', ')));
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; s.defs[0].opacity = 0.15; v.updateLabel(s.defs[0]); for (const i of [1, 2, 4]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(800);
  await page.screenshot({ path: out + '/ai-01.png' });
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
