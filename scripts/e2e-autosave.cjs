const { chromium } = require('playwright');
// Gravação automática: faz uma incisão, recarrega a página e recupera o trabalho.
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const page = await ctx.newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console ' + m.text()); });
  const ready = () => page.waitForFunction(() => {
    const s = window.surgiplan?.state;
    return s && s.labels && document.getElementById('busy').classList.contains('hidden') && window.surgiplan.viewer.patient.children.length >= 6;
  }, null, { timeout: 180000 });
  await page.goto('http://localhost:4173/?demo&todas');
  await ready();
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.click('button[data-mode="incision"]');
  const proj = async (p) => page.evaluate((p) => {
    const v = window.surgiplan.viewer;
    const s = v.toScene(p).project(v.camera);
    const r = v.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height };
  }, p);
  for (const x of [-35, 0, 35]) {
    const s = await proj([x, -60, -120 + Math.abs(x) * 0.25]);
    await page.mouse.click(s.x, s.y);
  }
  await page.click('#btn-apply');
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 60000 });
  await page.waitForFunction(() => /Gravado/.test(document.getElementById('st-save').textContent), null, { timeout: 60000 });
  console.log('estado:', await page.textContent('#st-save'));
  const sumBefore = await page.evaluate(() => window.surgiplan.state.labels.reduce((a, v) => a + v, 0));

  await page.goto('http://localhost:4173/?todas');
  await page.waitForSelector('#wl-recover:not(.hidden)', { timeout: 20000 });
  console.log('recuperar:', (await page.textContent('#wl-recover')).replace(/\s+/g, ' '));
  await page.click('#rc-open');
  await ready();
  await page.waitForFunction(() => window.surgiplan.state.history.length > 0, null, { timeout: 120000 });
  const after = await page.evaluate(() => ({ h: window.surgiplan.state.history.map((h) => h.text), sum: window.surgiplan.state.labels.reduce((a, v) => a + v, 0) }));
  console.log('histórico recuperado:', after.h.join(' | ').replace(/<[^>]+>/g, ''));
  if (after.sum !== sumBefore) errors.push(`etiquetas diferentes após recuperar (${after.sum} vs ${sumBefore})`);
  // descartar
  await page.goto('http://localhost:4173/?todas');
  await page.waitForSelector('#wl-recover:not(.hidden)', { timeout: 20000 });
  await page.click('#rc-discard');
  await page.waitForSelector('#wl-recover.hidden', { state: 'attached' });
  await page.waitForTimeout(500);
  await page.goto('http://localhost:4173/?todas');
  await page.waitForTimeout(1500);
  if (!(await page.$('#wl-recover.hidden'))) errors.push('o aviso de recuperação continua após descartar');
  console.log('errors', errors);
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})();
