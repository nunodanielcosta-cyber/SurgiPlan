// Teste de fumo: renderização cinemática (path tracing do volume). Sem GPU (SwiftShader) é lento:
// usa poucas amostras. Uso: node scripts/e2e-cinematic.cjs <pasta-dicom | "fantoma"> <pasta-capturas> [amostras]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, out, sppArg] = process.argv.slice(2);
const SPP = Number(sppArg) || 8;
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /THREE\.|GL_INVALID|shader/i.test(m.text())) errors.push(m.text()); });
  await page.goto('http://localhost:4173/?todas');
  const idle = (t = 400000) => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: t });
  if (dir === 'fantoma') await page.click('text=Carregar fantoma de demonstração');
  else await page.setInputFiles('#in-files', fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await idle();
  const run = async (name, setup) => {
    await page.evaluate(async ([spp]) => { window.surgiplan.viewer.cine.maxSpp = spp; }, [SPP]);
    if (setup) await page.evaluate(setup);
    await page.evaluate(() => { const s = document.getElementById('cine-preset'); s.value = window.surgiplan.viewer.cine.preset; });
    await page.evaluate(() => window.surgiplan.viewer.refreshCinematic());
    const t = Date.now();
    await page.waitForFunction(() => window.surgiplan.viewer.cine.done, null, { timeout: 900000 });
    const ms = (Date.now() - t) / SPP;
    await page.waitForTimeout(300);
    await page.locator('#viewport').screenshot({ path: path.join(out, name) });
    console.log(name, `${(ms / 1000).toFixed(1)} s/amostra (CPU)`, await page.textContent('#cine-spp'));
  };
  await page.click('text=Oblíqua');
  await page.click('#cine-toggle');
  await run('cine-tecidos.png');
  await run('cine-osso.png', () => { window.surgiplan.viewer.cine.preset = 'osso'; });
  // corte sagital + partes moles transparentes
  await run('cine-corte.png', () => {
    const sp = window.surgiplan, v = sp.state.volume;
    sp.viewer.cine.preset = 'tecidos';
    sp.viewer.setClipping([{ axis: 0, value: v.origin[0] + v.spacing[0] * v.dims[0] * 0.5, keepBelow: true }]);
    sp.viewer.setView('lateral-e');
  });
  await run('cine-transparente.png', () => {
    const sp = window.surgiplan;
    sp.viewer.setClipping([]);
    sp.viewer.setView('oblíqua');
    sp.viewer.cine.preset = 'transparente';
  });
  console.log('erros:', errors.length ? errors.slice(0, 5) : 'nenhum');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})();
