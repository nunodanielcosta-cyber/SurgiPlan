// Teste de fumo: oncologia (pincel, margem, ressecção, mandíbula, níveis, nervos) no fantoma. Uso: node scripts/e2e-oncology.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  const idle = () => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });
  await idle();
  // pincel: nova estrutura e alguns toques nas vistas 2D
  await page.fill('#on-newname', 'Tumor pintado');
  await page.click('#on-brush');
  await page.waitForTimeout(500);
  const painted = await page.evaluate(() => {
    const sp = window.surgiplan, v = sp.state.volume;
    const ijk = (p) => [0, 1, 2].map((a) => Math.round((p[a] - v.origin[a]) / v.spacing[a]));
    for (let x = 18; x <= 24; x += 2) sp.slicePick(ijk([x, -10, -60]));
    const id = sp.state.structDefs.find((d) => d.name === 'Tumor pintado').id;
    let c = 0; for (const s of sp.state.structs) if (s === id) c++;
    return c;
  });
  console.log('voxels pintados:', painted);
  await page.click('[data-mode="navigate"]').catch(() => {});
  await page.waitForTimeout(800);
  // tumor do fantoma
  const tid = await page.evaluate(() => window.surgiplan.state.structDefs.find((d) => /Tumor \(fantoma\)/.test(d.name)).id);
  await page.selectOption('#on-tumor', String(tid));
  await page.click('#on-margin-show'); await idle();
  console.log('margem:', await page.textContent('#on-report'));
  await page.click('#on-bone'); await idle();
  console.log('mandíbula:', (await page.textContent('#on-report')).replace(/\s+/g, ' ').slice(0, 400));
  await page.click('#on-levels'); await idle();
  console.log('níveis:', await page.textContent('#on-report'));
  await page.click('#on-nerves'); await idle();
  console.log('nervos:', (await page.textContent('#on-report')).slice(0, 300));
  await page.click('#view-buttons button[data-view="oblíqua"]').catch(() => {}); await page.waitForTimeout(800);
  await page.screenshot({ path: out + '/onc-01.png' });
  await page.click('#on-resect'); await idle(); await page.waitForTimeout(1500);
  console.log('ressecção:', (await page.textContent('#on-report')).replace(/\s+/g, ' ').slice(0, 500));
  await page.screenshot({ path: out + '/onc-02.png' });
  console.log('estruturas:', await page.evaluate(() => window.surgiplan.state.structDefs.map((d) => d.name).filter((n) => /Nível|Nervo|Ramo|Tumor/.test(n)).join(' | ')));
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
