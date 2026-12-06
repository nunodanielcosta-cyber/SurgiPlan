// Teste: paleta de comandos (⌘K), lista de verificação do plano e tema claro.
// Uso: node scripts/e2e-ux.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  const fail = (m) => errors.push('FALHA: ' + m);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo');
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });

  // ---- paleta de comandos
  await page.keyboard.press('Control+k');
  if (await page.$eval('#cp-pop', (e) => e.classList.contains('hidden'))) fail('Ctrl+K não abriu a paleta');
  await page.keyboard.type('implante');
  await page.waitForTimeout(150);
  const first = await page.$$eval('#cp-list li b', (b) => b.map((x) => x.textContent));
  console.log('procura «implante»:', first.slice(0, 5).join(' | '));
  if (!first.some((t) => /implante/i.test(t))) fail('a procura não encontrou os implantes');
  await page.screenshot({ path: out + '/u-01-paleta.png' });
  // sem acentos e por sinónimo
  await page.fill('#cp-input', 'fibula');
  await page.waitForTimeout(100);
  if (!(await page.$$eval('#cp-list li b', (b) => b.some((x) => /fíbula/i.test(x.textContent))))) fail('procura sem acentos (fibula)');
  await page.fill('#cp-input', 'opg');
  await page.waitForTimeout(100);
  if (!(await page.$$eval('#cp-list li b', (b) => b.some((x) => /panor/i.test(x.textContent))))) fail('sinónimo opg → panorâmica');
  // escolher uma secção: vai para a etapa certa
  await page.fill('#cp-input', 'implantes dentários');
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  if (!(await page.$eval('#cp-pop', (e) => e.classList.contains('hidden')))) fail('a paleta não fechou');
  if (!(await page.$eval('#implant-card', (e) => !e.classList.contains('hidden') && e.getBoundingClientRect().height > 0))) fail('não mostrou o cartão dos implantes');
  if ((await page.textContent('#panel-title')) !== 'Reconstrução') fail('não mudou para a etapa Reconstrução');
  // "/" abre e Esc fecha
  await page.click('#three');
  await page.keyboard.press('/');
  if (await page.$eval('#cp-pop', (e) => e.classList.contains('hidden'))) fail('"/" não abriu a paleta');
  await page.keyboard.press('Escape');
  if (!(await page.$eval('#cp-pop', (e) => e.classList.contains('hidden')))) fail('Esc não fechou a paleta');

  // ---- lista de verificação
  await page.click('#tb-check');
  await page.waitForTimeout(500);
  const ck = await page.evaluate(() => window.surgiplan.checklistTool.items.map((i) => `${i.id}:${i.status}`));
  console.log('verificação:', ck.join(' '));
  const st = Object.fromEntries(ck.map((x) => x.split(':')));
  if (st.exam !== 'warn') fail('fantoma devia dar alerta no exame');
  if (st.seg !== 'ok') fail('segmentação devia estar ok');
  if (st.save !== 'todo') fail('plano ainda não guardado');
  const before = await page.textContent('#tb-ck');
  await page.check('input[data-ck="mdt"]');
  await page.waitForTimeout(100);
  const after = await page.textContent('#tb-ck');
  console.log('progresso:', before, '→', after);
  if (before === after) fail('confirmar um item não atualizou o progresso');
  // "Ir" leva ao sítio onde se resolve
  await page.click('#ck-list [data-goto="btn-save-plan"]');
  await page.waitForTimeout(300);
  if ((await page.textContent('#panel-title')) !== 'Exame') fail('"Ir" não abriu a etapa do plano');
  await page.click('#tb-check');
  await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/u-02-verificacao.png' });
  // guardado com o plano e no relatório
  const saved = await page.evaluate(async () => {
    const sp = window.surgiplan;
    const bytes = await sp.buildPlan(false);
    sp.checklistTool.manual = {};
    await sp.openPlan(bytes);
    return sp.checklistTool.manual.mdt === true;
  });
  if (!saved) fail('a lista de verificação não foi guardada no plano');

  // ---- tema claro
  await page.click('#tb-theme');
  await page.waitForTimeout(500);
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'light') fail('tema claro');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  if (!/238, 242, 246/.test(bg)) fail('fundo do tema claro: ' + bg);
  await page.screenshot({ path: out + '/u-03-tema-claro.png' });
  await page.reload();
  await page.waitForFunction(() => window.surgiplan?.state?.labels, null, { timeout: 240000 });
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'light') fail('o tema não ficou guardado');
  await page.click('#tb-theme');
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'dark') fail('voltar ao tema escuro');

  await browser.close();
  console.log('erros:', JSON.stringify(errors));
  if (errors.length) process.exit(1);
})();
