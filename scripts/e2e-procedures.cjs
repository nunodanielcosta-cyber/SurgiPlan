// Teste no browser: tiroidectomia e traqueotomia executadas no modelo, e comparação de desenhos de retalho.
// Pré-requisitos: npm run build && npx vite preview --port 4173. Uso: node scripts/e2e-procedures.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2] || 'e2e-output';
const fail = (m) => {
  console.error('FALHOU: ' + m);
  process.exit(1);
};
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 120000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 180000 });
  const text = async (sel) => (await page.textContent(sel)).replace(/\s+/g, ' ');
  const active = () => page.evaluate(() => window.surgiplan.state.history.filter((h) => !h.undone).length);

  // ---------- tiroidectomia total + nível VI bilateral
  await page.click('.rail-btn[data-tab="oncologia"]');
  await page.locator('#ty-card').scrollIntoViewIfNeeded();
  await page.click('#tx-box summary');
  await page.selectOption('#tx-extent', 'total');
  await page.selectOption('#tx-central', 'bilateral');
  const h0 = await active();
  await page.click('#tx-run');
  await idle();
  const tx = await text('#tx-report');
  console.log('tiroidectomia:', tx.slice(0, 400));
  if (!/Hipocalcemia/.test(tx) || !/Peça/.test(tx)) fail('relatório da tiroidectomia');
  if ((await active()) !== h0 + 1) fail('tiroidectomia não entrou no histórico');
  if (!(await page.evaluate(() => [...window.surgiplan.viewer.customs.keys()].some((k) => k.startsWith('tx-nerve'))))) fail('recorrentes não desenhados');
  await page.screenshot({ path: out + '/proc-01-tiroidectomia.png' });
  await page.click('#btn-undo');
  await idle();
  if ((await active()) !== h0) fail('desfazer a tiroidectomia');

  // ---------- traqueotomia cirúrgica
  await page.locator('#tq-box').scrollIntoViewIfNeeded();
  await page.click('#tq-box summary');
  await page.selectOption('#tq-level', '2-3');
  await page.selectOption('#tq-tech', 'cirúrgica');
  await page.click('#tq-run');
  await idle();
  const tq = await text('#tq-report');
  console.log('traqueotomia:', tq.slice(0, 400));
  if (!/Cânula sugerida/.test(tq) || !/Pele → parede anterior\s*\d/.test(tq)) fail('relatório da traqueotomia');
  if ((await active()) !== h0 + 1) fail('traqueotomia não entrou no histórico');
  await page.screenshot({ path: out + '/proc-02-traqueotomia.png' });
  const sum = await page.evaluate(() => window.surgiplan.proceduresTool.summary());
  if (!/Traqueotomia cirúrgica/.test(sum)) fail('resumo dos procedimentos: ' + sum);

  // ---------- retalhos: encerramento direto e comparação de desenhos
  const proj = async (p) => page.evaluate((p) => { const v = window.surgiplan.viewer; const s = v.toScene(p).project(v.camera); const r = v.renderer.domElement.getBoundingClientRect(); return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height }; }, p);
  await page.click('button[data-mode="flap"]');
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.waitForTimeout(300);
  await page.selectOption('#f-type', 'primary');
  const s = await proj([25, -90, 75]);
  await page.mouse.click(s.x, s.y);
  await page.fill('#f-radius', '7');
  await page.dispatchEvent('#f-radius', 'input');
  await page.click('#btn-apply');
  await idle();
  const fm = await text('#f-metrics');
  console.log('fusiforme:', fm.slice(0, 300));
  if (!/pregas|dog/i.test(fm)) fail('métricas do modelo de pele (pregas) em falta');
  await page.click('#f-compare');
  await idle();
  const cmp = await text('#f-compare-report');
  console.log('comparação:', cmp.slice(0, 500));
  if (!/Romboide|romboide/.test(cmp) || !/fusiforme/i.test(cmp) || !/Melhor/i.test(cmp)) fail('comparação de desenhos');
  await page.screenshot({ path: out + '/proc-03-comparacao.png' });

  await browser.close();
  const real = errors.filter((e) => !/favicon|404|WebGL|GPU stall|GL_|swiftshader/i.test(e));
  if (real.length) {
    console.log('ERROS:\n' + real.join('\n'));
    process.exit(1);
  }
  console.log('OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
