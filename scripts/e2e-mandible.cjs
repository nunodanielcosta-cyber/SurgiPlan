// Teste de fumo: mandíbula (osteotomias, guias, fíbula, placa) e guardar/abrir plano. Uso: node scripts/e2e-mandible.cjs <pasta>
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
  const ready = () => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 240000 });
  await page.goto('http://localhost:4173/?demo&todas');
  await ready();
  console.log('isolated', await page.evaluate(() => crossOriginIsolated));
  await page.click('button[data-mode="mandible"]');
  // pontos sobre a cortical vestibular direita (por cliques reais: projeção no ecrã de pontos do osso)
  await page.click('#view-buttons button[data-view="lateral-d"]'); await page.waitForTimeout(300);
  const pts = await page.evaluate(() => {
    const sp = window.surgiplan, ctx = sp.editCtx(); const pick = { pickable: new Set([4, 6]) };
    return [-0.9, -0.7, -0.5, -0.3].map((t) => { const c = [46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t)]; let nx = 2 * 58 * t / 46, ny = -1; const l = Math.hypot(nx, ny); nx /= l; ny /= l; return sp.raymarch(ctx, [c[0] + nx * 40, c[1] + ny * 40, c[2]], [-nx, -ny, 0], pick).p; });
  });
  for (const p of pts) {
    const s = await page.evaluate((p) => { const v = window.surgiplan.viewer; const q = v.toScene(p).project(v.camera); const r = v.renderer.domElement.getBoundingClientRect(); return { x: r.left + (q.x + 1) / 2 * r.width, y: r.top + (1 - q.y) / 2 * r.height }; }, p);
    await page.mouse.click(s.x, s.y);
  }
  console.log('mandible points', await page.evaluate(() => window.surgiplan.state && document.getElementById('tool-info').textContent));
  await page.click('#mb-resect'); await idle();
  await page.click('#mb-guides'); await idle();
  // fíbula
  await page.click('button[data-mode="fibula"]');
  await page.click('#fb-from-mand');
  await page.evaluate(() => window.surgiplan.applyTool()); await idle();
  await page.click('#fb-apply'); await idle(); await page.waitForTimeout(500);
  await page.click('button[data-mode="mandible"]');
  await page.click('#mb-plate'); await idle(); await page.waitForTimeout(500);
  console.log('report:', await page.textContent('#mb-report'));
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; for (const i of [0,1,2,4]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } for (const d of s.structDefs) { d.visible = false; v.updateLabel({ id: 1000 + d.id, key: 'struct', color: d.color, opacity: 1, visible: false, paletteCode: 100 + d.id }); } });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/m-01.png' });
  await page.click('#view-buttons button[data-view="lateral-d"]'); await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/m-02-lat.png' });
  for (const [btn, name] of [['#mb-stl-guides', 'guias'], ['#mb-stl-plate', 'placa'], ['#mb-stl-model', 'modelo']]) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click(btn)]);
    await d.saveAs(`${out}/m-${name}.stl`);
    console.log(name, fs.statSync(`${out}/m-${name}.stl`).size);
  }
  const before = await page.evaluate(() => ({ h: window.surgiplan.state.history.length, n: window.surgiplan.state.notes.length, s: window.surgiplan.state.structDefs.length, l: window.surgiplan.state.labels.reduce((a, x) => a + x, 0) }));
  console.log('before', JSON.stringify(before), 'log:', (await page.textContent('#log')).replace(/\s+/g, ' ').slice(0, 600));
  // guardar (sem e com imagem)
  const [p1] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-plan')]);
  await p1.saveAs(out + '/plano.surgiplan'); await idle();
  await page.check('#plan-img');
  const [p2] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-plan')]);
  await p2.saveAs(out + '/plano-img.surgiplan'); await idle();
  console.log('plan sizes', fs.statSync(out + '/plano.surgiplan').size, fs.statSync(out + '/plano-img.surgiplan').size);
  // reabrir com imagem numa página nova (sem DICOM)
  await page.goto('http://localhost:4173/?todas');
  await page.setInputFiles('#in-plan', out + '/plano-img.surgiplan');
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Plano aberto') || document.getElementById('toast').textContent.includes('Não foi'), null, { timeout: 300000 });
  await idle(); await page.waitForTimeout(800);
  console.log('toast:', await page.textContent('#toast'));
  const after = await page.evaluate(() => ({ h: window.surgiplan.state.history.length, n: window.surgiplan.state.notes.length, s: window.surgiplan.state.structDefs.length, l: window.surgiplan.state.labels.reduce((a, x) => a + x, 0) }));
  console.log('after', JSON.stringify(after));
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/m-03-reopened.png' });
  // desfazer funciona após reabrir
  await page.click('#btn-undo'); await idle();
  console.log('undo ok', await page.evaluate(() => window.surgiplan.state.history.filter((h) => h.undone).length));
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
