// Teste: laringe e hipofaringe no fantoma (T sugerido, laringectomia, defeito faríngeo, estoma,
// exposição transoral e endoscopia virtual).
// Uso: node scripts/e2e-larynx.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
  const errors = [];
  const fail = (m) => errors.push('FALHA: ' + m);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 240000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit; }, null, { timeout: 240000 });
  await idle();

  await page.click('.rail-btn[data-tab="oncologia"]');
  await page.locator('#lx-card').scrollIntoViewIfNeeded();
  await page.selectOption('#lx-mob', 'normal');
  await page.click('#lx-run');
  await idle();
  const t = await page.textContent('.lx-t b').catch(() => '');
  console.log('T sugerido:', t, '·', (await page.textContent('.lx-t span').catch(() => '')));
  if (!/^T[1-4]/.test(t || '')) fail('sem T sugerido');
  const subs = await page.$$eval('.lx-bars span', (s) => s.map((x) => x.textContent));
  console.log('subsítios:', subs.join(', '));
  if (!subs.some((s) => /glote/.test(s))) fail('subsítios sem glote/supraglote');
  if (!(await page.$('.lx-unc'))) fail('medidas incertas não assinaladas');
  const opts = await page.$$eval('#lx-res option', (o) => o.map((x) => x.textContent));
  console.log('opções:', opts.join(' | '));
  if (opts.length !== 8) fail('devia listar 8 técnicas');
  // corda fixa → T3
  await page.selectOption('#lx-mob', 'fixa');
  await page.waitForTimeout(200);
  if ((await page.textContent('.lx-t b')) !== 'T3') fail('corda fixa devia dar T3');
  await page.screenshot({ path: out + '/lx-01-estadiamento.png' });

  // laringectomia total: peça + margem, depois aplicar
  await page.selectOption('#lx-res', 'total');
  await page.click('#lx-preview');
  await idle();
  const mg = await page.textContent('#lx-margin');
  console.log('margem:', mg);
  if (!/100\s*%/.test(mg)) fail('o tumor devia estar todo dentro da peça');
  await page.screenshot({ path: out + '/lx-02-peca.png' });
  const nHist = await page.evaluate(() => window.surgiplan.state.history.length);
  await page.click('#lx-apply');
  await idle();
  await page.waitForTimeout(500);
  if ((await page.evaluate(() => window.surgiplan.state.history.length)) !== nHist + 1) fail('a laringectomia não entrou no plano');
  const rec = await page.textContent('#lx-recon');
  console.log('reconstrução:', rec.replace(/\s+/g, ' ').slice(0, 260));
  if (!/prótese/i.test(rec) || !/Mucosa que fica/.test(rec)) fail('sem defeito faríngeo / prótese');

  // exposição e endoscopia (desfaz a ressecção primeiro para haver lúmen)
  await page.evaluate(() => window.surgiplan.undo());
  await idle();
  await page.click('#lx-expo');
  await idle();
  const ex = await page.textContent('#lx-expo-report');
  console.log('exposição:', ex.replace(/\s+/g, ' ').slice(0, 200));
  if (!/Exposição (favorável|intermédia|difícil)/.test(ex)) fail('sem classificação da exposição');
  await page.click('#lx-endo');
  await idle();
  if (!(await page.evaluate(() => window.surgiplan.viewer.endoscopeActive))) fail('endoscopia não ativou');
  await page.$eval('#lx-endo-pos', (e) => { e.value = String(Math.round(Number(e.max) * 0.45)); e.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(600);
  console.log('endoscópio em:', await page.textContent('#lx-endo-where'));
  await page.screenshot({ path: out + '/lx-03-endoscopia.png' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  if (await page.evaluate(() => window.surgiplan.viewer.endoscopeActive)) fail('Esc não saiu da endoscopia');

  // relatório inclui o resumo
  const sum = await page.evaluate(() => window.surgiplan.larynxTool.summary());
  if (!/Laringe\/hipofaringe/.test(sum)) fail('resumo para o relatório');

  await browser.close();
  console.log('erros:', JSON.stringify(errors));
  if (errors.length) process.exit(1);
})();
