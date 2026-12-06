// Teste de fumo: modo realista do visualizador 3D (capturas atlas vs. realista, com e sem corte).
// Uso: node scripts/e2e-realism.cjs <pasta-dicom | "fantoma"> <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, out] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /THREE/.test(m.text())) errors.push(m.text()); });
  await page.goto('http://localhost:4173/?todas');
  const idle = (t = 400000) => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: t });
  if (dir === 'fantoma') await page.click('text=Carregar fantoma de demonstração');
  else await page.setInputFiles('#in-files', fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await idle();
  const shot = async (name) => { await page.waitForTimeout(1500); await page.locator('#viewport').screenshot({ path: path.join(out, name) }); };
  await page.click('text=Oblíqua');
  await shot('atlas.png');
  const t0 = Date.now();
  await page.click('#real-toggle');
  await shot('realista.png');
  console.log('ativação + 1.º fotograma (ms):', Date.now() - t0 - 1500);
  // corte sagital para ver os planos (gordura, músculo, osso, mucosa)
  await page.evaluate(() => {
    const sp = window.surgiplan, v = sp.state.volume;
    const cx = v.origin[0] + v.spacing[0] * v.dims[0] * 0.5;
    sp.viewer.setClipping([{ axis: 0, value: cx, keepBelow: true }]);
  });
  await page.click('text=Lat. esq');
  await shot('realista-corte.png');
  await page.click('#real-toggle');
  await shot('atlas-corte.png');
  // tempo médio de fotograma no modo realista
  await page.click('#real-toggle');
  const ms = await page.evaluate(async () => {
    const v = window.surgiplan.viewer, n = 10, t = performance.now();
    for (let i = 0; i < n; i++) { v.requestRender(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }
    return (performance.now() - t) / n;
  });
  console.log('fotograma realista (ms, SwiftShader/CPU):', ms.toFixed(0));
  console.log('erros:', errors.length ? errors.slice(0, 5) : 'nenhum');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})();
