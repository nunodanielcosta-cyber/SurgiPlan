// Teste de fumo no browser (fibula). Pré-requisitos: npm run build && npx vite preview --port 4173; Playwright instalado.
// Uso: node scripts/e2e-fibula.cjs <pasta-capturas>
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
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 120000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 180000 });
  const proj = async (p) => page.evaluate((p) => { const v = window.surgiplan.viewer; const s = v.toScene(p).project(v.camera); const r = v.renderer.domElement.getBoundingClientRect(); return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height }; }, p);
  // 1) mandibulectomia segmentar direita (só osso)
  await page.click('#view-buttons button[data-view="lateral-d"]');
  await page.click('button[data-mode="region"]');
  await page.click('.chip[data-preset="bone"]');
  await page.fill('#r-depth', '45');
  for (const [y, z] of [[-75, -30], [-35, -30], [-35, -68], [-75, -68]]) { const s = await proj([-70, y, z]); await page.mouse.click(s.x, s.y); }
  await page.click('#btn-apply'); await idle();
  // 2) espelho
  await page.selectOption('#r-mode', 'mirror');
  for (const [y, z] of [[-75, -30], [-35, -30], [-35, -68], [-75, -68]]) { const s = await proj([-70, y, z]); await page.mouse.click(s.x, s.y); }
  await page.click('#btn-apply'); await idle();
  // 3) contorno sobre o osso/reconstrução: pontos ao longo do corpo mandibular direito
  await page.click('button[data-mode="fibula"]');
  const n = await page.evaluate(() => {
    const sp = window.surgiplan, ctx = sp.editCtx();
    const pick = { pickable: new Set([4, 6]) };
    const pts = [];
    for (const t of [-0.98, -0.85, -0.7, -0.55, -0.4, -0.25]) {
      const c = [46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t)];
      // normal exterior do arco (no plano horizontal)
      let nx = 2 * 58 * t / 46, ny = -1; const l = Math.hypot(nx, ny); nx /= l; ny /= l;
      const hit = sp.raymarch(ctx, [c[0] - nx * 0 + nx * 60, c[1] + ny * 60, c[2]], [-nx, -ny, 0], pick);
      if (hit) pts.push(hit);
    }
    sp.fibulaTool.points.push(...pts);
    return pts.length;
  });
  console.log('fibula points', n);
  await page.evaluate(() => window.surgiplan.applyTool()); await page.waitForTimeout(500);
  console.log('report:', (await page.textContent('#fb-report')).replace(/\s+/g, ' ').slice(0, 400));
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; for (const i of [0,1,2,4]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } for (const d of s.structDefs) { d.visible = false; v.updateLabel({ id: 1000 + d.id, key: 'struct', color: d.color, opacity: 1, visible: false, paletteCode: 100 + d.id }); } s.defs[5].opacity = 0.35; v.updateLabel(s.defs[5]); });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/fb-01.png', timeout: 120000 });
  await page.click('#view-buttons button[data-view="superior"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/fb-02-sup.png', timeout: 120000 });
  // 4) STL
  const [d1] = await Promise.all([page.waitForEvent('download'), page.click('#fb-stl-segs')]);
  await d1.saveAs(out + '/fibula-segs.stl');
  const [d2] = await Promise.all([page.waitForEvent('download'), page.click('#fb-stl-guide')]);
  await d2.saveAs(out + '/fibula-guide.stl');
  console.log('stl sizes', fs.statSync(out + '/fibula-segs.stl').size, fs.statSync(out + '/fibula-guide.stl').size);
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
