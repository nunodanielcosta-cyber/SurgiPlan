// Teste no browser dos acrescentos: retalhos bilobado/V-Y/nasogeniano, tampas dos cortes, RTSTRUCT exportado → importado,
// relatório da TAC da perna e soma de doses (interface). Pré-requisitos: npm run build && npx vite preview --port 4173.
// Uso: node scripts/e2e-additions.cjs <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = process.argv[2];
const check = (ok, msg) => { if (!ok) throw new Error('falhou: ' + msg); console.log('ok:', msg); };
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 180000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 180000 });
  const proj = async (p) => page.evaluate((p) => { const v = window.surgiplan.viewer; const s = v.toScene(p).project(v.camera); const r = v.renderer.domElement.getBoundingClientRect(); return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height }; }, p);

  // 1) retalhos novos na testa
  await page.click('button[data-mode="flap"]');
  await page.click('#view-buttons button[data-view="anterior"]'); await page.waitForTimeout(300);
  for (const type of ['bilobed', 'vy', 'nasolabial']) {
    await page.selectOption('#f-type', type);
    const s = await proj([25, -90, 75]); await page.mouse.click(s.x, s.y);
    await page.fill('#f-radius', '8'); await page.dispatchEvent('#f-radius', 'input');
    await page.click('#btn-apply'); await idle(); await page.waitForTimeout(300);
    const m = (await page.textContent('#f-metrics')).replace(/\s+/g, ' ');
    console.log(type, '|', m.slice(0, 200));
    check(/encerr|closed|%/i.test(m), `métricas do retalho ${type}`);
    await page.screenshot({ path: path.join(out, `add-flap-${type}.png`) });
  }
  await page.click('button[data-mode="navigate"]');

  // 2) tampas dos cortes
  await page.evaluate(() => { const c = window.surgiplan.state.clip[0]; c.t = 0.5; });
  await page.evaluate(() => document.querySelectorAll('#clips .clip input[type=range]')[0].dispatchEvent(new Event('input')));
  await page.waitForTimeout(1500);
  const capsOn = await page.evaluate(() => window.surgiplan.viewer.capCount());
  await page.screenshot({ path: path.join(out, 'add-caps-on.png') });
  await page.evaluate(() => { const c = document.getElementById('clip-caps'); c.checked = false; c.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(800);
  const capsOff = await page.evaluate(() => window.surgiplan.viewer.capCount());
  check(capsOn > 0 && capsOff === 0, `tampas: ${capsOn} com, ${capsOff} sem`);
  await page.evaluate(() => { const c = document.getElementById('clip-caps'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await page.evaluate(() => document.querySelectorAll('#clips .clip input[type=checkbox]')[0].click());

  // 3) RTSTRUCT: exportar uma estrutura e voltar a importá-la
  await page.evaluate(async () => {
    const sp = window.surgiplan, v = sp.state.volume, [nx, ny, nz] = v.dims;
    const c = v.dims.map((d) => d / 2), vox = [];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
      if (((i - c[0]) * v.spacing[0]) ** 2 + ((j - c[1]) * v.spacing[1]) ** 2 + ((k - c[2]) * v.spacing[2]) ** 2 < 144) vox.push(i + nx * (j + ny * k));
    await sp.addStructure('Esfera teste', vox, { color: '#9c27b0', source: 'pincel' });
  });
  await idle();
  const [d] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => document.getElementById('hp-rt').click())]);
  const rt = path.join(out, 'add-rt.dcm');
  await d.saveAs(rt);
  await page.setInputFiles('#hp-import', rt);
  await page.waitForFunction(() => /importada/.test(document.getElementById('hp-import-report').textContent), null, { timeout: 120000 });
  const rep = (await page.textContent('#hp-import-report')).replace(/\s+/g, ' ');
  console.log('importação |', rep);
  check(/Esfera teste/.test(rep), 'RTSTRUCT importado com o nome');
  const vox = rep.match(/(\d+) voxels/);
  check(vox && Math.abs(+vox[1] - 4.0 / 3 * Math.PI * 12 ** 3 / (await page.evaluate(() => window.surgiplan.state.volume.spacing.reduce((a, b) => a * b, 1)))) / +vox[1] < 0.3, 'volume importado ≈ esfera exportada');

  // 4) relatório da TAC da perna (resultado sintético) e ajuste do diâmetro
  await page.evaluate(() => {
    window.surgiplan.fibulaTool.applyLeg({
      side: 'dta.', slices: [], lengthMm: 360, truncated: { head: false, ankle: false },
      usable: { fromMm: 60, toMm: 290, lengthMm: 230 }, diam: { min: 11, mean: 14.2, max: 17 }, contrast: true,
      perforators: [{ fromHeadMm: 150, center: [0, 0, 0], toSkinMm: 18, slices: 4 }, { fromHeadMm: 210, center: [0, 0, 0], toSkinMm: 22, slices: 3 }],
      axis: [], notes: ['teste'],
    });
  });
  const leg = (await page.textContent('#fb-leg-report')).replace(/\s+/g, ' ');
  console.log('perna |', leg.slice(0, 300));
  check(/Perfurantes/.test(leg) && (await page.inputValue('#fb-diam')) === '14', 'relatório da perna e diâmetro');

  // 5) soma de doses: interface presente
  check(await page.$('#fu-sum-run') !== null && await page.$('#fu-deform') !== null, 'controlos de soma de doses e registo deformável');
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
