// Teste: laringe e hipofaringe no fantoma (T sugerido, laringectomia, defeito faríngeo, estoma,
// exposição transoral e endoscopia virtual).
// Uso: node scripts/e2e-larynx.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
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

  // ---- cartilagens automáticas (renomeia as do fantoma para obrigar a detetar)
  await page.evaluate(() => {
    const st = window.surgiplan.state;
    const ids = new Set(st.structDefs.filter((d) => /cartilagem|hioide/i.test(d.name)).map((d) => d.id));
    for (let i = 0; i < st.structs.length; i++) if (ids.has(st.structs[i])) st.structs[i] = 0;
    st.structDefs = st.structDefs.filter((d) => !ids.has(d.id));
  });
  await page.click('#lx-auto');
  await idle();
  await page.waitForTimeout(800);
  const made = await page.evaluate(() => window.surgiplan.state.structDefs.filter((d) => /^(Cartilagem tiroide|Cartilagem cricoide|Osso hioide)$/.test(d.name)).length);
  console.log('cartilagens criadas:', made, '·', (await page.textContent('#lx-auto-info')).slice(0, 120));
  if (made !== 3) fail('devia criar as 3 estruturas (tiroide, cricoide, hioide)');
  if (!(await page.$('.lx-t b'))) fail('a análise não correu após detetar as cartilagens: ' + (await page.textContent('#lx-report')).slice(0, 300));

  // ---- mapa endoscópico: supraglote T1 vs T2 só pela endoscopia
  await page.selectOption('#lx-mob', 'normal');
  await page.click('#lx-map [data-r="pir-r"]');
  await page.waitForTimeout(200);
  if (!(await page.$('#lx-map [data-r="pir-r"].on'))) fail('a região não ficou marcada');
  const tEndo = (await page.textContent('.lx-t span', { timeout: 3000 }).catch(() => '')) || '';
  console.log('com endoscopia:', tEndo);
  if (!/endoscopia/.test(tEndo)) fail('o T não indica a endoscopia');
  await page.screenshot({ path: out + '/lx-04-mapa.png' });
  await page.click('#lx-endo-clear');

  // ---- RM sem 2.ª série: pede a fusão
  await page.click('#lx-mri');
  if (!/Fusão/.test(await page.textContent('#lx-mri-report'))) fail('devia pedir a RM registada');

  // ---- TLM/TORS
  await page.click('#lx-tlm');
  await idle();
  const tlm = await page.textContent('#lx-tlm-report');
  console.log('transoral:', tlm.replace(/\s+/g, ' ').slice(0, 200));
  if (!/Laringoscópio/.test(tlm) || !/carótida/i.test(tlm)) fail('plano transoral incompleto');

  // ---- supracricoide passo a passo
  await page.selectOption('#lx-res', 'chep');
  await page.click('#lx-steps');
  await page.waitForTimeout(300);
  const steps = await page.textContent('#lx-steps-report');
  console.log('CHEP:', steps.replace(/\s+/g, ' ').slice(-160));
  if (!/Cricohioidoepiglotopexia: aproximar/.test(steps)) fail('sem pexia');
  await page.screenshot({ path: out + '/lx-05-chep.png' });

  // ---- retalho: faringolaringectomia → tubular + molde
  await page.selectOption('#lx-res', 'faringolaringectomia');
  await page.click('.rail-btn[data-tab="reconstrucao"]');
  await page.click('#lx-recon-run');
  await idle();
  const rc = await page.textContent('#lx-recon');
  if (!/tubular/.test(rc) || !/Risco/.test(rc)) fail('sem retalho tubular / risco de fístula');
  if (await page.$eval('#lx-flap-svg', (b) => b.disabled)) fail('molde desativado');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#lx-flap-svg')]);
  console.log('molde:', dl.suggestedFilename());

  // ---- registo de desfechos
  await page.click('.rail-btn[data-tab="bloco"]');
  await page.fill('#lx-r-pt', 'pT3');
  await page.selectOption('#lx-r-fistula', 'não');
  await page.fill('#lx-r-prosth', '8');
  await page.click('#lx-reg-save');
  const stats = await page.textContent('#lx-reg-stats');
  if (!/Casos\s*1/.test(stats)) fail('registo não guardou: ' + stats);

  // ---- relatório para a reunião
  await page.click('.rail-btn[data-tab="oncologia"]');
  const [pop] = await Promise.all([page.waitForEvent('popup'), page.click('#lx-mdt')]);
  await pop.waitForLoadState();
  const ptxt = await pop.textContent('body');
  if (!/reunião multidisciplinar/.test(ptxt) || !/Opções de ressecção/.test(ptxt)) fail('relatório da reunião incompleto');
  const nImg = await pop.$$eval('.shots img', (i) => i.length);
  console.log('relatório MDT: imagens', nImg);
  if (nImg < 3) fail('relatório sem imagens da endoscopia');
  await pop.screenshot({ path: out + '/lx-06-mdt.png', fullPage: true });
  await pop.close();

  // relatório inclui o resumo
  const sum = await page.evaluate(() => window.surgiplan.larynxTool.summary());
  if (!/Laringe\/hipofaringe/.test(sum)) fail('resumo para o relatório');

  await browser.close();
  console.log('erros:', JSON.stringify(errors));
  if (errors.length) process.exit(1);
})();
