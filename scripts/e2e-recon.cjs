// Teste de fumo: reconstrução (defeito, sugestões, vasos, arco de rotação, preenchimento). Uso: node scripts/e2e-recon.cjs <pasta>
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
  // tumor sintético na pele/mandíbula esquerda + ressecção composta
  await page.evaluate(async () => {
    const sp = window.surgiplan, v = sp.state.volume;
    const vox = [];
    const [nx, ny, nz] = v.dims;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = v.origin[0] + i * v.spacing[0], y = v.origin[1] + j * v.spacing[1], z = v.origin[2] + k * v.spacing[2];
      if ((x - 40) ** 2 + (y + 50) ** 2 + (z + 45) ** 2 < 100) vox.push(i + nx * (j + ny * k));
    }
    await sp.addStructure('Tumor jugal', vox, { color: '#9c27b0' });
  });
  await idle();
  const tid = await page.evaluate(() => window.surgiplan.state.structDefs.find((d) => d.name === 'Tumor jugal').id);
  await page.selectOption('#on-tumor', String(tid));
  await page.check('#on-incl-bone'); await page.check('#on-incl-skin');
  await page.click('#on-resect'); await idle(); await page.waitForTimeout(1000);
  await page.click('#rc-analyse'); await idle();
  console.log('defeito:', (await page.textContent('#rc-report')).replace(/\s+/g, ' ').slice(0, 900));
  await page.selectOption('#rc-flap', 'submental');
  await page.click('#rc-pivot-auto'); await page.waitForTimeout(300);
  console.log('pivô:', await page.textContent('#rc-pivot-info'));
  await page.click('#rc-reach'); await idle(); await page.waitForTimeout(800);
  console.log('alcance:', (await page.textContent('#rc-reach-info')).replace(/\s+/g, ' ').slice(0, 500));
  await page.click('#view-buttons button[data-view="lateral esq"], #view-buttons button:has-text("Lat. esq")'); await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('rc-reach-info').scrollIntoView());
  await page.screenshot({ path: out + '/rc-01.png' });
  // grande peitoral: sem clavículas no fantoma → aviso
  await page.selectOption('#rc-flap', 'pmmc');
  await page.click('#rc-pivot-auto'); await page.waitForTimeout(300);
  console.log('toast:', await page.evaluate(() => document.querySelector('#toasts, .toast')?.textContent?.slice(0, 200)));
  await page.selectOption('#rc-apply-kind', 'Fíbula');
  await page.click('#rc-apply'); await idle(); await page.waitForTimeout(1500);
  console.log('registo:', (await page.textContent('#log')).replace(/\s+/g, ' ').slice(-300));
  await page.screenshot({ path: out + '/rc-02.png' });
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
