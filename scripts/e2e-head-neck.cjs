// Teste: cavidade oral (DOI, mandíbula), esvaziamento por subsítio, base do crânio, osso temporal,
// pele e submandibular, TNM, plano de via aérea (lista de verificação), relatório MDT, retalho livre
// e registo de resultados, no fantoma.
// Uso: node scripts/e2e-head-neck.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(120000);
  const errors = [];
  const fail = (m) => errors.push('FALHA: ' + m);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 240000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit; }, null, { timeout: 240000 });
  await idle();
  const text = (sel) => page.textContent(sel).then((t) => (t || '').replace(/\s+/g, ' '));
  const addSphere = (name, c, r) => page.evaluate(async ({ name, c, r }) => {
    const v = window.surgiplan.state.volume;
    const [nx, ny, nz] = v.dims, sp = v.spacing, o = v.origin;
    const idx = [];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = o[0] + i * sp[0], y = o[1] + j * sp[1], z = o[2] + k * sp[2];
      if ((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2 <= r * r) idx.push(i + nx * (j + ny * k));
    }
    const s = window.surgiplan.state.structs;
    for (const i of idx) s[i] = 0;
    return window.surgiplan.addStructure(name, idx, { color: '#ff00ff' });
  }, { name, c, r });
  const has3D = (prefix) => page.evaluate((p) => [...window.surgiplan.viewer.customs.keys()].some((k) => k.startsWith(p)), prefix);

  await page.click('.rail-btn[data-tab="oncologia"]');

  // ---------- cavidade oral: língua T2
  const tongue = await addSphere('Tumor língua', [-8, -55, -27], 5);
  await idle();
  await page.locator('#oc-card').scrollIntoViewIfNeeded();
  await page.click('#oc-run');
  await idle();
  const oc = await text('#oc-report');
  console.log('cavidade oral:', oc.slice(0, 260));
  if (!/T2/.test(oc) || !/língua/.test(oc)) fail('cavidade oral: devia ser T2 da língua');
  if (!/DOI/.test(oc)) fail('sem DOI');
  if ((await page.inputValue('#tnm-t')) !== 'T2') fail('T não passou para o cartão TNM');
  await page.screenshot({ path: out + '/hn-01-cavidade-oral.png' });

  // ---------- esvaziamento
  await page.locator('#nd-card').scrollIntoViewIfNeeded();
  await page.click('#nd-run');
  await idle();
  const nd = await text('#nd-report');
  console.log('esvaziamento:', nd.slice(0, 260));
  if (!/seletivo/.test(nd) || !/Ia, Ib, IIa, IIb, III, IV/.test(nd)) fail('esvaziamento da língua devia ser seletivo I–IV');
  if (!/acessório/.test(nd)) fail('sem estruturas a preservar');
  if (!(await has3D('nd-'))) fail('níveis não desenhados em 3D');
  await page.screenshot({ path: out + '/hn-02-esvaziamento.png' });

  // ---------- TNM
  await page.locator('#tnm-card').scrollIntoViewIfNeeded();
  await page.click('#tnm-run');
  const tnm = await text('#tnm-report');
  console.log('TNM:', tnm.slice(0, 160));
  if (!/T2 N0 M0/.test(tnm) || !/estádio II\b/.test(tnm)) fail('TNM devia ser T2N0M0 estádio II');

  // ---------- relatório MDT (cavidade oral)
  await page.selectOption('#mdt-region', 'oc');
  const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 60000 }), page.click('#mdt-open')]);
  await popup.waitForLoadState();
  const mdt = (await popup.textContent('body')).replace(/\s+/g, ' ');
  if (!/Cavidade oral e mandíbula — reunião/.test(mdt) || !/TNM sugerido/.test(mdt)) fail('relatório MDT incompleto');
  if ((await popup.$$('img')).length < 4) fail('relatório MDT sem imagens');
  await popup.close();

  // ---------- retalho livre (ressecção do tumor da língua)
  await page.selectOption('#on-tumor', String(tongue));
  await page.click('#on-resect');
  await idle();
  await page.waitForTimeout(800);
  await page.click('.rail-btn[data-tab="reconstrucao"]');
  await page.locator('#ff-card').scrollIntoViewIfNeeded();
  await page.click('#ff-run');
  await idle();
  const ff = await text('#ff-report');
  console.log('retalho livre:', ff.slice(0, 300));
  if (!/Defeito/.test(ff) || !/Antebraço radial|Perfurante da sural|Anterolateral/.test(ff)) fail('ranking de retalhos livres em falta');
  if (!/Pedículo até/.test(ff) || !(await has3D('ff-pedicle'))) fail('pedículo não calculado/desenhado');
  await page.screenshot({ path: out + '/hn-03-retalho-livre.png' });
  await page.click('.rail-btn[data-tab="oncologia"]');

  // ---------- base do crânio (pós-estiloide)
  await addSphere('Tumor parafaríngeo', [-22, 4, -25], 5);
  await idle();
  await page.locator('#sb-card').scrollIntoViewIfNeeded();
  await page.click('#sb-run');
  await idle();
  const sb = await text('#sb-report');
  console.log('base do crânio:', sb.slice(0, 220));
  if (!/pós-estiloide/.test(sb) || !/Transcervical/.test(sb)) fail('compartimento/abordagem da base do crânio');
  if (!(await has3D('sb-'))) fail('marcos não desenhados');
  await page.screenshot({ path: out + '/hn-04-base-cranio.png' });
  await page.click('#sb-card summary');
  await page.check('[data-tb="facialParesis"]');
  await page.click('#tb-run');
  if (!/T4N0/.test(await text('#tb-report'))) fail('Pittsburgh com paresia facial devia ser T4');

  // ---------- pele e submandibular
  await page.locator('#sk-card').scrollIntoViewIfNeeded();
  await page.selectOption('#sk-hist', 'melanoma');
  await page.fill('#sk-breslow', '1.5');
  await page.click('#sk-run');
  const sk = await text('#sk-report');
  console.log('pele:', sk.slice(0, 200));
  if (!/Margem clínica/.test(sk) || !/Gânglio sentinela ?sim/.test(sk)) fail('plano de pele/melanoma');
  await addSphere('Tumor submandibular', [-34, -42, -62], 5);
  await idle();
  await page.click('#sm-run');
  await idle();
  if (!/sialadenectomia/.test(await text('#sk-report'))) fail('submandibular devia sugerir sialadenectomia');

  // ---------- via aérea (tiroide) → lista de verificação
  await page.locator('#ty-card').scrollIntoViewIfNeeded();
  await page.click('#ty-run');
  await idle();
  await page.locator('#ap-card').scrollIntoViewIfNeeded();
  await page.selectOption('#ap-region', 'tiroide');
  await page.click('#ap-run');
  const ap = await text('#ap-report');
  console.log('via aérea:', ap.slice(0, 200));
  if (!/Risco de intubação difícil: baixo/.test(ap) || !/Tubo/.test(ap)) fail('plano de via aérea da tiroide');
  await page.waitForTimeout(800);
  if (!(await page.evaluate(() => document.body.textContent.includes('Risco de intubação difícil comunicado')))) fail('risco de intubação não passou para a lista de verificação');

  // ---------- registo de resultados
  await page.click('.rail-btn[data-tab="bloco"]');
  await page.locator('#out-card').scrollIntoViewIfNeeded();
  await page.selectOption('#out-region', 'cavidade oral');
  await page.fill('#out-code', 'E2E-1');
  await page.fill('[data-out="pdoi"]', '7');
  await page.selectOption('[data-out="margin"]', 'livres (≥ 5 mm)');
  await page.fill('#out-pt', 'pT2');
  await page.fill('#out-pn', 'pN0');
  await page.click('#out-save');
  await page.waitForTimeout(300);
  const st = await text('#out-stats');
  console.log('resultados:', st.slice(0, 200));
  if (!/cavidade oral 1/.test(st) || !/Concordância do TNM sugerido: T 100 %, N 100 %/.test(st)) fail('estatísticas do registo');
  await page.screenshot({ path: out + '/hn-05-resultados.png' });

  const real = errors.filter((e) => !/favicon|Failed to load resource/.test(e));
  if (real.length) {
    console.error(real.join('\n'));
    process.exit(1);
  }
  console.log('OK: cabeça e pescoço 3');
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
