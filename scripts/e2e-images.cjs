// Teste de fumo: importação de cortes JPEG (não DICOM) e comparação com o DICOM original.
// Uso: node scripts/e2e-images.cjs <pasta-jpeg> <pasta-dicom> <pasta-capturas> <px mm> <corte mm>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [jdir, ddir, out, px, sl] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?todas');
  const idle = () => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 400000 });
  const summary = () => page.evaluate(() => {
    const s = window.surgiplan.state, v = s.volume, c = [0, 0, 0, 0, 0, 0, 0];
    for (const l of s.labels) c[l]++;
    const vox = v.spacing[0] ** 3 / 1000;
    const ext = v.dims.map((d, a) => ((d - 1) * v.spacing[a]).toFixed(0)).join('×');
    return { ext, pele: (c[1] * vox).toFixed(0), gordura: (c[2] * vox).toFixed(0), moles: (c[3] * vox).toFixed(0), osso: (c[4] * vox).toFixed(0), banner: !document.getElementById('nondicom-banner').classList.contains('hidden') };
  });
  // referência: DICOM
  await page.setInputFiles('#in-files', fs.readdirSync(ddir).map((f) => path.join(ddir, f)));
  await idle();
  const ref = await summary();
  console.log('DICOM  :', JSON.stringify(ref));
  // JPEG
  const files = fs.readdirSync(jdir).map((f) => path.join(jdir, f));
  await page.setInputFiles('#in-images', files);
  await page.waitForSelector('#im-panel:not(.hidden)');
  console.log('painel :', (await page.textContent('#im-info')).replace(/\s+/g, ' '));
  await page.fill('#im-px', px);
  await page.fill('#im-slice', sl);
  await page.selectOption('#im-plane', 'axial');
  await page.selectOption('#im-first', 'start');
  await page.selectOption('#im-window', 'moles');
  await page.locator('#im-panel').screenshot({ path: path.join(out, 'painel.png') });
  await page.click('#im-import');
  await idle();
  const j = await summary();
  console.log('JPEG   :', JSON.stringify(j));
  console.log('registo:', (await page.textContent('#log')).replace(/\s+/g, ' ').slice(0, 400));
  await page.click('text=Oblíqua');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, 'jpeg-3d.png') });
  const rel = (a, b) => Math.abs(a - b) / Math.max(1, b);
  const ok = j.banner && !ref.banner && j.ext === ref.ext && rel(+j.osso, +ref.osso) < 0.35 && rel(+j.moles + +j.gordura + +j.pele, +ref.moles + +ref.gordura + +ref.pele) < 0.15;
  console.log(ok ? 'OK' : 'DIFERENÇA GRANDE', '· erros:', errors.length ? errors.slice(0, 4) : 'nenhum');
  await browser.close();
  process.exit(ok && !errors.length ? 0 : 1);
})();
