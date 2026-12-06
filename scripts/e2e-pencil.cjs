// Teste: Apple Pencil simulado (eventos de caneta) — traço contínuo da incisão no 3D, palma ignorada,
// pincel 2D com pressão e cursor ao pairar. Uso: node scripts/e2e-pencil.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => { if (!/setPointerCapture/.test(e.message)) errors.push(e.message); });
  // eventos sintéticos não têm ponteiro real: setPointerCapture falha (só no teste)
  page.on('console', (m) => { if (m.type() === 'error' && !/setPointerCapture/.test(m.text())) errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.click('button[data-mode="incision"]');
  await page.waitForTimeout(400);
  // traço da caneta ao longo do pescoço
  const n = await page.evaluate(async () => {
    const v = window.surgiplan.viewer, c = v.renderer.domElement;
    const proj = (p) => { const s = v.toScene(p).project(v.camera); const r = c.getBoundingClientRect(); return [r.left + (s.x + 1) / 2 * r.width, r.top + (1 - s.y) / 2 * r.height]; };
    const ev = (type, xy, extra = {}) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'pen', pressure: 0.6, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: xy[0], clientY: xy[1], ...extra }));
    const pts = []; for (let x = -35; x <= 35; x += 2) pts.push(proj([x, -60, -120 + Math.abs(x) * 0.25]));
    ev('pointerdown', pts[0]);
    for (const p of pts.slice(1)) ev('pointermove', p);
    ev('pointerup', pts[pts.length - 1]);
    // palma logo a seguir: não deve acrescentar pontos
    const before = window.surgiplan.state.points.length;
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'touch', button: 0, buttons: 1, clientX: pts[3][0], clientY: pts[3][1] + 40 }));
    c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'touch', button: 0, buttons: 0, clientX: pts[3][0], clientY: pts[3][1] + 40 }));
    return { stroke: before, afterPalm: window.surgiplan.state.points.length, controls: v.controls.enabled };
  });
  console.log('pontos do traço:', JSON.stringify(n));
  if (n.stroke < 10 || n.afterPalm !== n.stroke || !n.controls) errors.push('traço da caneta incorreto ' + JSON.stringify(n));
  await page.screenshot({ path: out + '/pencil-01.png' });
  // pincel 2D: cursor ao pairar
  await page.fill('#on-newname', 'Lápis');
  await page.click('#on-brush');
  await page.waitForTimeout(300);
  const cur = await page.evaluate(() => {
    const c = document.getElementById('c-axial'), r = c.getBoundingClientRect();
    const at = (p) => c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', pressure: p, buttons: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    at(0.1); const small = document.getElementById('brush-cursor').getBoundingClientRect().width;
    at(1); const big = document.getElementById('brush-cursor').getBoundingClientRect().width;
    return { small, big, hidden: document.getElementById('brush-cursor').classList.contains('hidden') };
  });
  console.log('cursor do pincel:', JSON.stringify(cur));
  if (cur.hidden || !(cur.big > cur.small * 2)) errors.push('cursor do pincel incorreto');
  await page.click('[data-mode="navigate"]').catch(() => {});
  if (!(await page.evaluate(() => document.getElementById('brush-cursor').classList.contains('hidden')))) errors.push('cursor não escondido');
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
