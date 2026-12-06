// Teste de fumo: modo bloco, vista do doente, folheto e RA com câmara (câmara falsa do Chromium). Uso: node scripts/e2e-or.cjs <pasta>
const { chromium } = require('playwright');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 }, permissions: ['camera'] });
  const page = await context.newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  const idle = () => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });
  await idle();
  // plano: incisão simulada não é trivial aqui → ressecção do tumor + reconstrução
  const tid = await page.evaluate(() => window.surgiplan.state.structDefs.find((d) => /Tumor/.test(d.name)).id);
  await page.selectOption('#on-tumor', String(tid));
  await page.check('#on-incl-skin');
  await page.click('#on-resect'); await idle(); await page.waitForTimeout(800);
  await page.selectOption('#rc-apply-kind', 'ALT');
  await page.click('#rc-apply'); await idle(); await page.waitForTimeout(800);
  // modo bloco
  await page.click('#or-start'); await page.waitForTimeout(800);
  await page.keyboard.press('PageUp'); await idle(); await page.waitForTimeout(800);
  console.log('bloco:', (await page.textContent('#or-bar')).replace(/\s+/g, ' ').slice(0, 300));
  await page.screenshot({ path: out + '/or-01.png' });
  await page.click('#or-exit'); await idle(); await page.waitForTimeout(500);
  console.log('passos ativos após sair:', await page.evaluate(() => window.surgiplan.state.history.filter((h) => !h.undone).length));
  // vista do doente
  await page.click('#pv-start'); await idle(); await page.waitForTimeout(500);
  await page.click('#pv-next'); await idle(); await page.waitForTimeout(800);
  console.log('doente:', (await page.textContent('#pv-bar')).replace(/\s+/g, ' ').slice(0, 300));
  await page.screenshot({ path: out + '/pv-01.png' });
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#pv-leaflet')]);
  await popup.waitForLoadState(); await idle();
  await popup.screenshot({ path: out + '/pv-leaflet.png' });
  console.log('folheto:', (await popup.textContent('body')).replace(/\s+/g, ' ').slice(0, 300));
  await page.click('#pv-exit'); await idle();
  // RA com câmara falsa
  await page.click('#ar-start'); await page.waitForTimeout(1500);
  const res = await page.evaluate(() => {
    const sp = window.surgiplan, v = sp.viewer, or = sp.orTool;
    const lm = [[0, -95, 20], [0, -110, -10], [0, -90, -60], [-60, -10, -5], [60, -10, -5], [-30, -85, 10], [30, -85, 10]];
    sp.state.landmarks = lm.map((p, i) => ({ name: 'P' + (i + 1), p }));
    const map = or.videoMap();
    const pose = v.currentPoseCV(map);
    const proj = (p) => { const R = pose.R, t = pose.t; const c = [0, 1, 2].map((i) => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2] + t[i]); return [pose.fx * c[0] / c[2] + pose.cx, pose.fy * c[1] / c[2] + pose.cy]; };
    or.videoPts = lm.map(proj);
    v.setView('lateral-d');
    or.align();
    return { status: document.getElementById('ar-status').textContent, video: document.getElementById('ar-video').videoWidth };
  });
  console.log('RA:', JSON.stringify(res));
  await page.waitForTimeout(800);
  await page.screenshot({ path: out + '/ar-01.png' });
  await page.click('#ar-exit');
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
