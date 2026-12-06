// Teste de fumo: integração hospitalar com um PACS DICOMweb simulado (Playwright route).
// Uso: node scripts/e2e-hospital.cjs <pasta-dicom> <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, out] = [process.argv[2], process.argv[3]];
(async () => {
  const files = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f)));
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
  const page = await context.newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
  const stowed = [];
  await context.route('https://pacs.test/**', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (req.headers()['authorization'] !== 'Bearer tok') return route.fulfill({ status: 401, headers: cors, body: '' });
    if (/\/studies$/.test(u.pathname) && req.method() === 'GET')
      return route.fulfill({ headers: { ...cors, 'Content-Type': 'application/dicom+json' }, body: JSON.stringify([{ '0020000D': { vr: 'UI', Value: ['9.9.9'] }, '00100010': { vr: 'PN', Value: [{ Alphabetic: 'Teste^Doente' }] }, '00100020': { vr: 'LO', Value: ['P1'] }, '00080020': { vr: 'DA', Value: ['20260301'] }, '00080061': { vr: 'CS', Value: ['CT'] } }]) });
    if (/\/series$/.test(u.pathname))
      return route.fulfill({ headers: { ...cors, 'Content-Type': 'application/dicom+json' }, body: JSON.stringify([{ '0020000E': { vr: 'UI', Value: ['9.9.9.1'] }, '00080060': { vr: 'CS', Value: ['CT'] }, '0008103E': { vr: 'LO', Value: ['Pescoço'] }, '00201209': { vr: 'IS', Value: [files.length] } }]) });
    if (/\/series\/[\d.]+$/.test(u.pathname)) {
      const b = 'bnd123';
      const parts = [];
      for (const f of files) { parts.push(Buffer.from(`--${b}\r\nContent-Type: application/dicom\r\n\r\n`), f, Buffer.from('\r\n')); }
      parts.push(Buffer.from(`--${b}--\r\n`));
      return route.fulfill({ headers: { ...cors, 'Content-Type': `multipart/related; type="application/dicom"; boundary=${b}` }, body: Buffer.concat(parts) });
    }
    if (req.method() === 'POST') {
      stowed.push({ url: u.pathname, ct: req.headers()['content-type'], size: req.postDataBuffer().length });
      return route.fulfill({ headers: { ...cors, 'Content-Type': 'application/dicom+json' }, body: JSON.stringify({ '00081199': { vr: 'SQ', Value: [{}, {}] } }) });
    }
    return route.fulfill({ status: 404, headers: cors, body: '' });
  });
  await page.goto('http://localhost:4173/?todas');
  const idle = (t = 400000) => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: t });
  await page.click('details:has(#hp-url) summary');
  await page.fill('#hp-url', 'https://pacs.test/dicom-web');
  await page.fill('#hp-auth', 'tok');
  await page.fill('#hp-q', 'P1');
  await page.click('#hp-search');
  await page.waitForSelector('.pacs-row');
  console.log('estudo:', (await page.textContent('.pacs-row')).replace(/\s+/g, ' '));
  await page.click('.pacs-row');
  await page.waitForSelector('.pacs-row .series button');
  await page.click('.pacs-row .series button');
  await idle();
  console.log('refs:', await page.evaluate(() => { const r = window.surgiplan.state.refs; return r && `${r.study.studyUID} ${r.seriesUID} ${r.instances.length} inst. FoR ${r.study.frameOfReferenceUID.slice(0, 20)}…`; }));
  // uma estrutura por crescimento simplificado: tumor esférico sintético no centro
  await page.evaluate(async () => {
    const sp = window.surgiplan, v = sp.state.volume, [nx, ny, nz] = v.dims;
    const c = v.dims.map((d) => d / 2), vox = [];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
      if (((i - c[0]) * v.spacing[0]) ** 2 + ((j - c[1]) * v.spacing[1]) ** 2 + ((k - c[2]) * v.spacing[2]) ** 2 < 144) vox.push(i + nx * (j + ny * k));
    await sp.addStructure('Tumor', vox, { color: '#9c27b0', source: 'pincel' });
  });
  await idle();
  for (const [btn, name] of [['#hp-seg', 'seg.dcm'], ['#hp-rt', 'rt.dcm']]) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click(btn)]);
    await d.saveAs(path.join(out, 'hosp-' + name));
    console.log(name, fs.statSync(path.join(out, 'hosp-' + name)).size, 'bytes');
  }
  await page.click('#hp-stow'); await idle(); await page.waitForTimeout(500);
  console.log('stow:', JSON.stringify(stowed));
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#hp-report')]);
  await popup.waitForLoadState();
  await popup.screenshot({ path: out + '/hosp-report.png', fullPage: false });
  console.log('relatório:', (await popup.textContent('body')).replace(/\s+/g, ' ').slice(0, 400));
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
