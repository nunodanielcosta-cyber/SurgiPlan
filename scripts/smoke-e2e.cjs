const { chromium } = require('playwright');
// Teste de fumo no browser: npm run build && npx vite preview --port 4173 &  depois  node scripts/smoke-e2e.cjs <pasta-capturas>
// Requer Playwright (npm i -D playwright && npx playwright install chromium).
const out = process.argv[2] || '.';
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
  // o runner do GitHub renderiza WebGL por software (SwiftShader): capturas podem passar de 30 s
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console ' + m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  const t0 = Date.now();
  await page.waitForFunction(() => {
    const s = window.surgiplan?.state;
    return s && s.labels && document.getElementById('busy').classList.contains('hidden') && window.surgiplan.viewer.patient.children.length >= 6;
  }, null, { timeout: 180000 });
  console.log('loaded+segmented+meshed in', Date.now() - t0, 'ms');
  await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/01-load.png' });

  // vista oblíqua
  await page.click('#view-buttons button[data-view="oblíqua"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/02-oblique.png' });

  // Incisão cervical: projetar pontos LPS para o ecrã
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.click('button[data-mode="incision"]');
  const proj = async (p) => page.evaluate((p) => {
    const v = window.surgiplan.viewer;
    const s = v.toScene(p).project(v.camera);
    const r = v.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height };
  }, p);
  for (const x of [-35, -15, 0, 15, 35]) {
    const z = -120 + Math.abs(x) * 0.25;
    const s = await proj([x, -60, z]);
    await page.mouse.click(s.x, s.y);
  }
  await page.waitForTimeout(300);
  console.log('incision info:', await page.textContent('#tool-info'));
  await page.screenshot({ path: out + '/03-incision-path.png' });
  await page.click('#btn-apply');
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 60000 });
  await page.waitForTimeout(400);
  await page.click('#view-buttons button[data-view="oblíqua"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/04-incision-done.png' });

  // Ressecção mandíbula direita (lado direito do doente = x negativo)
  await page.click('#view-buttons button[data-view="lateral-d"]');
  await page.click('button[data-mode="region"]');
  await page.click('.chip[data-preset="all"]');
  await page.fill('#r-depth', '45');
  await page.waitForTimeout(300);
  for (const [y, z] of [[-60, -30], [-30, -30], [-30, -65], [-60, -65]]) {
    const s = await proj([-70, y, z]);
    await page.mouse.click(s.x, s.y);
  }
  console.log('region info:', await page.textContent('#tool-info'));
  await page.screenshot({ path: out + '/05-region-path.png' });
  await page.click('#btn-apply');
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 60000 });
  await page.waitForTimeout(400);
  await page.click('#view-buttons button[data-view="oblíqua"]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/06-resection.png' });

  // Reconstrução por espelho do osso
  await page.click('#view-buttons button[data-view="lateral-d"]');
  await page.click('.chip[data-preset="bone"]');
  await page.selectOption('#r-mode', 'mirror');
  await page.fill('#r-depth', '45');
  for (const [y, z] of [[-60, -30], [-30, -30], [-30, -65], [-60, -65]]) {
    const s = await proj([-70, y, z]);
    await page.mouse.click(s.x, s.y);
  }
  await page.click('#btn-apply');
  await page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 60000 });
  await page.waitForTimeout(400);
  // esconder pele para ver o osso
  await page.evaluate(() => { const s = window.surgiplan.state; s.defs[0].opacity = 0.25; window.surgiplan.viewer.updateLabel(s.defs[0]); s.defs[1].visible=false; window.surgiplan.viewer.updateLabel(s.defs[1]); s.defs[2].opacity=0.35; window.surgiplan.viewer.updateLabel(s.defs[2]);});
  await page.click('#view-buttons button[data-view="oblíqua"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/07-reconstruction.png' });
  console.log('log:', (await page.textContent('#log')).replace(/\s+/g, ' '));

  // plano de corte sagital
  await page.evaluate(() => { const s = window.surgiplan.state; s.defs[0].opacity = 1; window.surgiplan.viewer.updateLabel(s.defs[0]); s.defs[1].visible=true; window.surgiplan.viewer.updateLabel(s.defs[1]); s.defs[2].opacity=1; window.surgiplan.viewer.updateLabel(s.defs[2]);});
  await page.locator('#clips .clip').first().locator('input[type=checkbox]').check();
  await page.click('#view-buttons button[data-view="lateral-e"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/08-clip.png' });
  console.log('errors:', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
