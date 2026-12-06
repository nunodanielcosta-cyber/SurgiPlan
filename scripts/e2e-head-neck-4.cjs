// Teste: assistente de caso (passos e filtro de cartões), resgate (carótida), maxilectomia (Brown),
// CTV adjuvante → estruturas, esvaziamento real vs planeado → registo, seguimento (calendário e
// comparação), implantes na fíbula planeada e registo cifrado (exportar/importar), no fantoma.
// Uso: node scripts/e2e-head-neck-4.cjs <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = process.argv[2] || '.';
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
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
  const visible = (sel) => page.$eval(sel, (e) => !e.classList.contains('case-hidden') && !e.classList.contains('hidden'));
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

  // ---------- assistente de caso
  await page.click('.rail-btn[data-tab="oncologia"]');
  await page.selectOption('#ca-kind', 'cavidade oral');
  const steps = await page.$$eval('#ca-steps li', (l) => l.length);
  console.log('passos cavidade oral:', steps);
  if (steps < 10) fail('assistente: devia ter ≥ 10 passos para a cavidade oral');
  if (await page.$eval('#ca-steps', (e) => e.textContent.includes('indisponível'))) fail('assistente: passo com id inexistente');
  await page.check('#ca-only');
  if (await visible('#sv-card')) fail('filtro: o cartão de resgate não devia aparecer num caso de cavidade oral');
  if (!(await visible('#oc-card'))) fail('filtro: o cartão da cavidade oral devia aparecer');
  await page.click('#ca-steps .ca-step[data-target="ff-run"]');
  await page.waitForTimeout(600);
  if (!(await page.$eval('#ff-card', (e) => !e.closest('section').classList.contains('hidden')))) fail('passo «Retalho livre» não abriu o separador Reconstrução');
  await page.screenshot({ path: out + '/hn4-01-assistente.png' });
  await page.click('.rail-btn[data-tab="oncologia"]');
  await page.uncheck('#ca-only');
  if (!(await visible('#sv-card'))) fail('desligar o filtro devia mostrar todos os cartões');

  // ---------- resgate: tumor junto à carótida direita
  await addSphere('Tumor recidiva', [-25, -14, -100], 8);
  await idle();
  await page.locator('#sv-card').scrollIntoViewIfNeeded();
  await page.fill('#sv-prev', '1');
  await page.fill('#sv-days', '60');
  await page.click('#sv-run');
  await idle();
  const sv = await text('#sv-report');
  console.log('resgate:', sv.slice(0, 400));
  if (!/Ressecabilidade/.test(sv) || !/°/.test(sv)) fail('resgate: sem graus de contacto/ressecabilidade');
  if (!/Plano pré-vertebral/.test(sv) || !/Crescimento/.test(sv)) fail('resgate: sem pré-vertebral/crescimento');
  await page.screenshot({ path: out + '/hn4-02-resgate.png' });

  // ---------- maxilectomia: tumor no maxilar direito → ressecção → Brown
  const maxT = await addSphere('Tumor maxila', [-16, -64, -16], 9);
  await idle();
  await page.selectOption('#on-tumor', String(maxT));
  await page.check('#on-incl-bone');
  await page.click('#on-resect');
  await idle();
  await page.waitForTimeout(500);
  await page.click('.rail-btn[data-tab="reconstrucao"]');
  await page.locator('#mx-card').scrollIntoViewIfNeeded();
  await page.click('#mx-run');
  await idle();
  const mx = await text('#mx-report');
  console.log('maxilectomia:', mx.slice(0, 400));
  if (!/Classe de Brown\s*Classe (I|II|III|IV|V|VI)/.test(mx)) fail('maxilectomia: sem classe de Brown');
  if (!/Reconstrução/.test(mx) || !/Órbita\s*preservar/.test(mx)) fail('maxilectomia: sem reconstrução/decisão da órbita');
  await page.check('#mx-globe');
  await page.click('#mx-run');
  await idle();
  if (!/Órbita\s*exenterar/.test(await text('#mx-report'))) fail('globo invadido devia levar a exenteração');
  await page.uncheck('#mx-globe');
  await page.click('#mx-guide');
  await idle();
  const mg = await text('#mx-guide-report');
  console.log('guia da maxila:', mg.slice(0, 300));
  if (!/Superfície de osteotomia/.test(mg) || !/Obturador/.test(mg)) fail('guia da maxila/obturador');
  if (!(await page.evaluate(() => window.surgiplan.viewer.customs.has('mx-guide')))) fail('guia da maxila não desenhado');
  const [dg] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#mx-stl-guide')]);
  const gstl = fs.readFileSync(await dg.path());
  if (gstl.length < 84 + 50 * 50) fail('STL do guia da maxila vazio');
  const [dob] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#mx-stl-obt')]);
  if (!(await dob.suggestedFilename()).includes('obturador')) fail('STL do obturador');
  await page.screenshot({ path: out + '/hn4-03-maxilectomia.png' });

  // ---------- esvaziamento proposto (língua) + leito + CTV
  await page.click('.rail-btn[data-tab="oncologia"]');
  const tongue = await addSphere('Tumor língua', [-8, -55, -27], 5);
  await idle();
  await page.locator('#nd-card').scrollIntoViewIfNeeded();
  await page.selectOption('#nd-site', 'cavidade oral');
  await page.click('#nd-run');
  await idle();
  await page.selectOption('#on-tumor', String(tongue));
  await page.uncheck('#on-incl-bone');
  await page.click('#on-resect');
  await idle();
  await page.waitForTimeout(500);
  await page.click('.rail-btn[data-tab="bloco"]');
  await page.locator('#bed-card').scrollIntoViewIfNeeded();
  await page.click('#bed-run');
  await idle();
  await page.check('#ctv-pn-d');
  await page.check('#ctv-margin');
  await page.click('#ctv-run');
  await idle();
  const ctv = await text('#ctv-report');
  console.log('CTV:', ctv.slice(0, 400));
  if (!/CTV 66 Gy — leito tumoral/.test(ctv)) fail('CTV: margem próxima devia dar 66 Gy no leito');
  if (!/CTV (60|54) Gy — níveis esvaziados/.test(ctv)) fail('CTV: sem níveis esvaziados');
  await page.click('#ctv-save');
  await page.waitForFunction(() => window.surgiplan.state.structDefs.some((d) => /^CTV 66 Gy/.test(d.name)), null, { timeout: 60000 }).catch(() => {});
  if (!(await page.evaluate(() => window.surgiplan.state.structDefs.some((d) => /^CTV 66 Gy/.test(d.name))))) fail('CTV não gravados como estruturas');
  await page.screenshot({ path: out + '/hn4-04-ctv.png' });

  // ---------- esvaziamento real: TAC pós-op com a gordura do lado direito removida
  await page.evaluate(() => {
    const sp = window.surgiplan, v = sp.state.volume;
    const post = v.data.slice();
    const [nx, ny, nz] = v.dims, s = v.spacing, o = v.origin;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const q = i + nx * (j + ny * k);
      if (o[0] + i * s[0] < -3 && post[q] >= -200 && post[q] <= -30) post[q] = 40;
    }
    sp.postopTool.post = post;
  });
  await page.locator('#ndpo-card').scrollIntoViewIfNeeded();
  await page.click('#ndpo-run');
  await idle();
  const nd = await text('#ndpo-report');
  console.log('esvaziamento real:', nd.slice(0, 400));
  if (!/esvaziado/.test(nd) || !/Concordância/.test(nd)) fail('esvaziamento real vs planeado');
  if (!/intacto/.test(nd)) fail('o lado esquerdo devia ficar intacto');
  await page.click('#ndpo-reg');
  if ((await page.inputValue('#out-region')) !== 'esvaziamento cervical') fail('registo não passou para esvaziamento cervical');
  console.log('registo:', await page.inputValue('#out-region'), '|', await page.inputValue('[data-out="levelsDone"]'), '|', await page.inputValue('[data-out="side"]'));
  if (!/IV dta\./.test(await page.inputValue('[data-out="levelsDone"]'))) fail('níveis esvaziados não preenchidos no registo');
  await page.fill('#out-code', 'E2E-4');
  await page.fill('[data-out="nodesByLevel"]', 'IIa 1/10; III 0/6');
  await page.click('#out-save');
  await page.waitForTimeout(300);
  const st = await text('#out-stats');
  if (!/Gânglios positivos por nível/.test(st)) fail('estatísticas por nível em falta');
  await page.screenshot({ path: out + '/hn4-05-esvaziamento-real.png' });

  // ---------- seguimento
  await page.locator('#fu-card').scrollIntoViewIfNeeded();
  await page.fill('#fu-code', 'E2E-4');
  await page.fill('#fu-date', '2026-01-15');
  await page.click('#fu-run');
  const fu = await text('#fu-report');
  if (!/2026-03-15/.test(fu) || !/PET-TC/.test(fu)) fail('calendário de seguimento');
  // exame anterior: o mesmo tumor da língua com metade do volume e um gânglio que cresceu
  await page.evaluate(() => {
    const prev = { date: '2025-01-01', tumorMl: 0.2, nodes: [] };
    localStorage.setItem('surgiplan-seguimento-v1', JSON.stringify({ 'E2E-4': [prev] }));
  });
  await page.click('#fu-save');
  await page.click('#fu-compare');
  const cmp = await text('#fu-report');
  console.log('comparação:', cmp.slice(0, 300));
  if (!/2025-01-01 →/.test(cmp) || !/suspeita de progressão/.test(cmp)) fail('comparação com o exame anterior');
  await page.screenshot({ path: out + '/hn4-06-seguimento.png' });

  // ---------- registo cifrado
  await page.locator('#out-card').scrollIntoViewIfNeeded();
  await page.fill('#out-pass', 'curta');
  await page.click('#out-export');
  await page.waitForTimeout(300);
  await page.fill('#out-pass', 'senha-de-teste-1');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#out-export')]);
  const file = path.join(out, 'registo.spreg');
  await dl.saveAs(file);
  const bytes = fs.readFileSync(file);
  if (bytes.slice(0, 6).toString() !== 'SPREG1') fail('ficheiro cifrado sem cabeçalho');
  if (bytes.includes(Buffer.from('E2E-4'))) fail('o ficheiro exportado não está cifrado');
  await page.evaluate(() => { localStorage.removeItem('surgiplan-resultados-v1'); localStorage.removeItem('surgiplan-seguimento-v1'); });
  await page.fill('#out-pass', 'senha-errada-xx');
  await page.setInputFiles('#out-import', file);
  await idle();
  await page.waitForTimeout(500);
  if (await page.evaluate(() => localStorage.getItem('surgiplan-seguimento-v1'))) fail('senha errada não devia importar');
  await page.fill('#out-pass', 'senha-de-teste-1');
  await page.setInputFiles('#out-import', file);
  await idle();
  await page.waitForFunction(() => !!localStorage.getItem('surgiplan-seguimento-v1'), null, { timeout: 30000 }).catch(() => {});
  const fuBack = await page.evaluate(() => JSON.parse(localStorage.getItem('surgiplan-seguimento-v1') || '{}'));
  if (!(fuBack['E2E-4']?.length >= 2)) fail('importação cifrada não repôs o seguimento');

  // ---------- implantes na fíbula planeada (mandibulectomia + fíbula)
  await page.click('.rail-btn[data-tab="cirurgia"]');
  await page.evaluate(() => {
    const sp = window.surgiplan, ctx = sp.editCtx(), pick = { pickable: new Set([4, 6]) };
    sp.setMode('mandible');
    for (const t of [-0.9, -0.7, -0.5, -0.3]) {
      const c = [46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t)];
      let nx = (2 * 58 * t) / 46, ny = -1; const l = Math.hypot(nx, ny); nx /= l; ny /= l;
      sp.mandibleTool.addPoint(sp.raymarch(ctx, [c[0] + nx * 40, c[1] + ny * 40, c[2]], [-nx, -ny, 0], pick));
    }
  });
  await page.click('#mb-resect'); await idle();
  await page.click('button[data-mode="fibula"]');
  await page.click('#fb-from-mand');
  await page.evaluate(() => window.surgiplan.applyTool()); await idle();
  await page.click('#fb-apply'); await idle();
  await page.click('button[data-mode="mandible"]');
  await page.click('#mb-plate'); await idle(); await page.waitForTimeout(500);
  const before = await page.evaluate(() => window.surgiplan.implantTool.implants.length);
  await page.click('.rail-btn[data-tab="reconstrucao"]');
  await page.locator('#im-fibula').scrollIntoViewIfNeeded();
  await page.click('#im-fibula');
  await idle();
  const im = await text('#im-fibula-report');
  console.log('implantes na fíbula:', im.slice(0, 400));
  const after = await page.evaluate(() => window.surgiplan.implantTool.implants.length);
  if (!(after > before)) fail('implantes não colocados na fíbula');
  if (!/Desnível médio\s*\d/.test(im)) fail('desnível até à crista não calculado');
  await page.click('#im-plate');
  await idle();
  const pc = await text('#im-fibula-report');
  console.log('placa × implantes:', pc.slice(0, 400));
  if (!/Parafusos da placa/.test(pc) || !/Segmento 1/.test(pc)) fail('verificação placa × implantes');
  if (!(await page.evaluate(() => [...window.surgiplan.viewer.customs.keys()].some((k) => k.startsWith('im-scr-'))))) fail('parafusos não desenhados');
  await page.screenshot({ path: out + '/hn4-07-implantes-fibula.png' });
  const [dfg] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#im-fibula-guide')]);
  if (!(await dfg.suggestedFilename()).includes('guia-fibula-implantes')) fail('STL do guia da fíbula com implantes');
  const fg = await text('#im-fibula-report');
  console.log('guia da fíbula:', fg.slice(0, 300));
  if (!/manga/.test(fg)) fail('guia da fíbula sem mangas de implante');

  // ---------- resumo
  const sum = await page.evaluate(() => window.surgiplan.headNeck4Tool.summary());
  console.log('resumo:', sum);
  if (!/Resgate/.test(sum) || !/CTV/.test(sum) || !/Placa × implantes/.test(sum)) fail('resumo incompleto');
  // análises em segundo plano: tempos no painel de desempenho
  const perf = await page.textContent('#perf-table');
  if (!/Resgate|CTV adjuvante/.test(perf)) fail('tempos das análises não aparecem no painel de desempenho');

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
