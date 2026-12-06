// Teste: tiroide, parótida, orofaringe (TORS), seios perinasais, leito operatório para RT,
// validação com contornos de referência e laringe planeada vs real, no fantoma.
// Uso: node scripts/e2e-regions.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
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
  const structNames = () => page.evaluate(() => window.surgiplan.state.structDefs.map((d) => d.name));
  /** acrescenta uma esfera como estrutura (nome com «tumor») */
  const addSphere = (name, c, r) => page.evaluate(async ({ name, c, r }) => {
    const v = window.surgiplan.state.volume;
    const [nx, ny, nz] = v.dims, sp = v.spacing, o = v.origin;
    const idx = [];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = o[0] + i * sp[0], y = o[1] + j * sp[1], z = o[2] + k * sp[2];
      if ((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2 <= r * r) idx.push(i + nx * (j + ny * k));
    }
    // a esfera substitui o que lá estiver (o tumor laríngeo do fantoma fica intacto noutro sítio)
    const s = window.surgiplan.state.structs;
    for (const i of idx) s[i] = 0;
    return window.surgiplan.addStructure(name, idx, { color: '#ff00ff' });
  }, { name, c, r });

  await page.click('.rail-btn[data-tab="oncologia"]');

  // ---------- tiroide
  await page.locator('#ty-card').scrollIntoViewIfNeeded();
  await page.click('#ty-run');
  await idle();
  const ty = await text('#ty-report');
  console.log('tiroide:', ty.slice(0, 220));
  if (!/Volume total/.test(ty) || !/Via: cervical/.test(ty)) fail('relatório da tiroide incompleto');
  if (!/recorrentes/.test(ty)) fail('sem nervos recorrentes');
  if (!(await page.evaluate(() => window.surgiplan.viewer.customs.has('ty-nlr-dta')))) fail('nervo recorrente não desenhado');
  await page.screenshot({ path: out + '/rg-01-tiroide.png' });
  await page.click('#ty-save');
  await page.waitForFunction(() => window.surgiplan.state.structDefs.some((d) => d.name === 'Compartimento central (nível VI)'), null, { timeout: 60000 }).catch(() => {});
  let names = await structNames();
  if (!names.includes('Compartimento central (nível VI)')) fail('nível VI não gravado');
  if (!names.some((n) => /recorrente dta/.test(n))) fail('nervo recorrente não gravado');

  // ---------- parótida (sem tumor parotídeo: só lobos e plano)
  await page.locator('#pa-card').scrollIntoViewIfNeeded();
  await page.click('#pa-run');
  await idle();
  const pa = await text('#pa-report');
  console.log('parótida:', pa.slice(0, 200));
  if (!/lobo superficial/.test(pa)) fail('parótida sem lobos');
  // tumor no lobo profundo esquerdo
  await addSphere('Tumor parótida', [47, 2, -20], 4);
  await page.selectOption('#pa-side', 'esquerda');
  await page.click('#pa-run');
  await idle();
  const pa2 = await text('#pa-report');
  console.log('parótida (tumor):', pa2.match(/Parotidectomia[^.]*|Excisão[^.]*/)?.[0]);
  if (!/total/.test(pa2)) fail('tumor do lobo profundo devia sugerir parotidectomia total');
  await page.screenshot({ path: out + '/rg-02-parotida.png' });

  // ---------- orofaringe
  await addSphere('Tumor amígdala', [-12, -14, -45], 5);
  await page.locator('#op-card').scrollIntoViewIfNeeded();
  await page.click('#op-run');
  await idle();
  const op = await text('#op-report');
  console.log('orofaringe:', op.slice(0, 200));
  if (!/TORS (possível|a confirmar)/.test(op)) fail('TORS devia ser possível/a confirmar');
  if (!/amígdala\/parede lateral direita/.test(op)) fail('subsítio da orofaringe');
  if (!/Ligadura transcervical/.test(op)) fail('sem recomendação de ligadura');
  await page.screenshot({ path: out + '/rg-03-tors.png' });

  // ---------- seios perinasais
  await addSphere('Tumor etmoide', [-14, -70, 20], 5);
  await page.locator('#sn-card').scrollIntoViewIfNeeded();
  await page.click('#sn-run');
  await idle();
  const sn = await text('#sn-report');
  console.log('seios:', sn.slice(0, 240));
  if (!/Órbita dta\..*(gordura|globo)/.test(sn)) fail('invasão da órbita direita não detetada');
  if (!/Transcribriforme/.test(sn)) fail('corredor transcribriforme em falta');
  await page.screenshot({ path: out + '/rg-04-seios.png' });
  await page.click('#sn-save');
  await page.waitForFunction(() => window.surgiplan.state.structDefs.some((d) => /Nervo ótico dta/.test(d.name)), null, { timeout: 60000 }).catch(() => {});
  names = await structNames();
  if (!names.some((n) => /Nervo ótico dta/.test(n))) fail('nervo ótico não gravado');

  // ---------- laringectomia total aplicada + leito operatório para RT
  await page.locator('#lx-card').scrollIntoViewIfNeeded();
  await page.selectOption('#lx-mob', 'fixa');
  await page.click('#lx-run');
  await idle();
  await page.selectOption('#lx-res', 'total');
  await page.click('#lx-apply');
  await idle();
  await page.click('.rail-btn[data-tab="bloco"]');
  await page.locator('#bed-card').scrollIntoViewIfNeeded();
  await page.click('#bed-run');
  await idle();
  const bed = await text('#bed-report');
  console.log('leito:', bed.slice(0, 220));
  if (!/Margem mínima prevista/.test(bed)) fail('leito operatório sem margem');
  if (!/Tumornapeça100/.test(bed.replace(/\s/g, ''))) fail('o tumor laríngeo devia estar todo na peça (os outros tumores não contam)');
  await page.click('#bed-save');
  await page.waitForFunction(() => window.surgiplan.state.structDefs.some((d) => d.name === 'Leito tumoral (CTV pós-op)'), null, { timeout: 60000 }).catch(() => {});
  names = await structNames();
  if (!names.includes('Leito tumoral (CTV pós-op)')) fail('leito tumoral não gravado');
  await page.screenshot({ path: out + '/rg-05-leito.png' });

  // ---------- laringe planeada vs real: TAC pós-op simulada (peça removida + prótese de 8 mm)
  await page.evaluate(() => {
    const sp = window.surgiplan;
    const v = sp.state.volume;
    const lx = sp.larynxTool.postopInputs();
    const post = v.data.slice();
    for (let i = 0; i < lx.planned.length; i++) if (lx.planned[i]) post[i] = 40;
    const [nx, ny, nz] = v.dims, s = v.spacing, o = v.origin, p = lx.puncture;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = o[0] + i * s[0], y = o[1] + j * s[1], z = o[2] + k * s[2];
      if (Math.hypot(x - p[0], z - p[2]) <= 2.6 && y >= p[1] - 0.5 && y <= p[1] + 7.5) post[i + nx * (j + ny * k)] = 900;
    }
    sp.postopTool.post = post;
  });
  await page.locator('#lxpo-card').scrollIntoViewIfNeeded();
  await page.click('#lxpo-run');
  await idle();
  const lxpo = await text('#lxpo-report');
  console.log('laringe pós-op:', lxpo.slice(0, 260));
  if (!/conforme o plano/.test(lxpo)) fail('peça devia estar conforme o plano');
  if (!/Prótese fonatória/.test(lxpo)) fail('prótese não encontrada');
  await page.click('#lxpo-reg');
  const match = await page.inputValue('#lx-r-match');
  const prosth = await page.inputValue('#lx-r-prosth');
  console.log('registo preenchido:', match, '%', prosth, 'mm');
  if (!(Number(match) >= 90)) fail('registo sem % de peça conforme');
  if (prosth !== '8') fail('prótese medida devia ser 8 mm');
  await page.screenshot({ path: out + '/rg-06-laringe-posop.png' });

  // ---------- validação: NIfTI de referência = cartilagens da aplicação (Dice 1)
  await page.locator('#val-card').scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const sp = window.surgiplan;
    const v = sp.state.volume, st = sp.state.structs, defs = sp.state.structDefs;
    const cric = defs.find((d) => /cricoide/i.test(d.name)).id, tc = defs.find((d) => /cartilagem tiroide/i.test(d.name)).id;
    const [nx, ny, nz] = v.dims, s = v.spacing, o = v.origin;
    const n = nx * ny * nz;
    const buf = new ArrayBuffer(352 + n);
    const dv = new DataView(buf);
    dv.setInt32(0, 348, true);
    [3, nx, ny, nz, 1, 1, 1, 1].forEach((x, i) => dv.setInt16(40 + 2 * i, x, true));
    dv.setInt16(70, 2, true);
    dv.setInt16(72, 8, true);
    [1, s[0], s[1], s[2], 1, 1, 1, 1].forEach((x, i) => dv.setFloat32(76 + 4 * i, x, true));
    dv.setFloat32(108, 352, true);
    dv.setInt16(252, 0, true);
    dv.setInt16(254, 1, true);
    [[-s[0], 0, 0, -o[0]], [0, -s[1], 0, -o[1]], [0, 0, s[2], o[2]]].forEach((r, a) => r.forEach((x, i) => dv.setFloat32(280 + 16 * a + 4 * i, x, true)));
    [0x6e, 0x2b, 0x31, 0].forEach((c, i) => dv.setUint8(344 + i, c));
    const img = new Uint8Array(buf, 352);
    for (let i = 0; i < n; i++) img[i] = st[i] === cric ? 1 : st[i] === tc ? 2 : 0;
    const put = (id, f) => {
      const dt = new DataTransfer();
      dt.items.add(f);
      const inp = document.getElementById(id);
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change'));
    };
    put('val-names', new File(['1,cricoid\n2,thyroid_cartilage'], 'labels.csv'));
    setTimeout(() => put('val-file', new File([buf], 'ref.nii')), 200);
  });
  await page.waitForFunction(() => !document.getElementById('val-run').disabled, null, { timeout: 60000 });
  await idle();
  const sel = await page.$$eval('#val-map select', (s) => s.map((x) => x.options[x.selectedIndex].text));
  console.log('emparelhamento:', sel.join(' | '));
  if (!sel.some((x) => /cricoide/i.test(x))) fail('emparelhamento automático falhou');
  await page.click('#val-run');
  await idle();
  const val = await text('#val-report');
  console.log('validação:', val.slice(0, 200));
  if (!/1,00/.test(val)) fail('Dice devia ser 1,00 com a referência idêntica');
  await page.click('#val-save');
  await page.waitForTimeout(300);
  if (!/Acumulado/.test(await text('#val-stats'))) fail('resumo acumulado em falta');
  await page.screenshot({ path: out + '/rg-07-validacao.png' });

  // o resumo do plano inclui os módulos
  const log = await page.evaluate(() => window.surgiplan.buildPlan ? JSON.stringify(window.surgiplan.state.notes.slice(-12)) : '');
  if (!/Tiroide/.test(log) || !/Leito operatório/.test(log)) fail('notas do plano sem os módulos novos');

  const real = errors.filter((e) => !/favicon|Failed to load resource/.test(e));
  if (real.length) {
    console.log(real.join('\n'));
    process.exitCode = 1;
  } else console.log('OK regiões');
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
