// Teste: molde em espelho, implantes + guia, panorâmica, comparar planos A/B, controlo pós-operatório e
// comandos de voz, no fantoma. Uso: node scripts/e2e-extras.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  const fail = (m) => errors.push('FALHA: ' + m);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 240000 });
  await page.goto('http://localhost:4173/?demo&todas');
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 240000 });

  // ---- mandibulectomia + fíbula (como no teste da mandíbula), para ter osteotomias e reconstrução
  await page.evaluate(() => {
    const sp = window.surgiplan, ctx = sp.editCtx(), pick = { pickable: new Set([4, 6]) };
    sp.setMode('mandible');
    for (const t of [-0.9, -0.7, -0.5, -0.3]) {
      const c = [46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t)];
      let nx = (2 * 58 * t) / 46, ny = -1; const l = Math.hypot(nx, ny); nx /= l; ny /= l;
      sp.mandibleTool.addPoint(sp.raymarch(ctx, [c[0] + nx * 40, c[1] + ny * 40, c[2]], [-nx, -ny, 0], pick));
    }
  });
  await page.click('#mb-resect'); await idle();
  await page.click('button[data-mode="fibula"]');
  await page.click('#fb-from-mand');
  await page.evaluate(() => window.surgiplan.applyTool()); await idle();
  await page.click('#fb-apply'); await idle();

  // ---- 1. molde em espelho
  await page.click('#mi-plane'); await idle();
  const fitTxt = await page.textContent('#mi-info');
  console.log('plano médio:', fitTxt);
  const midX = Number((/x = (-?[\d,]+)/.exec(fitTxt) || [])[1]?.replace(',', '.'));
  if (!(Math.abs(midX) < 2)) fail('plano médio do fantoma devia estar em x≈0');
  await page.click('#mi-pick');
  if ((await page.evaluate(() => window.surgiplan.state.mode)) !== 'mirror') fail('modo espelho');
  await page.evaluate(() => window.surgiplan.mirrorTool.setCenter([-27, -60, -47])); await idle();
  const mir = await page.evaluate(() => window.surgiplan.mirrorTool.result && { t: window.surgiplan.mirrorTool.result.templateCm3, m: window.surgiplan.mirrorTool.result.missingCm3 });
  console.log('molde:', JSON.stringify(mir), await page.textContent('#mi-info'));
  if (!mir || mir.t < 2 || mir.m < 0.5) fail('molde em espelho');
  await page.click('#mi-struct'); await idle();
  if (!(await page.evaluate(() => window.surgiplan.state.structDefs.some((d) => /Molde em espelho/.test(d.name))))) fail('estrutura do molde');
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/x-01-espelho.png' });

  // ---- 2. implantes (na fíbula e no lado nativo) e guia
  await page.click('#im-add');
  if ((await page.evaluate(() => window.surgiplan.state.mode)) !== 'implant') fail('modo implante');
  const nImpl = await page.evaluate(() => {
    const sp = window.surgiplan, ctx = sp.editCtx(), pick = { pickable: new Set([4, 6]) };
    for (const t of [-0.6, -0.45]) {
      const h = sp.raymarch(ctx, [46 * t, -80 + 58 * t * t, -33], [0, 0, -1], pick);
      if (h) sp.implantTool.add(h);
    }
    // lado nativo: no corpo da mandíbula (centro do tubo do fantoma), eixo vertical
    const t = 0.7;
    sp.implantTool.add({ p: [46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t) + 6.5], n: [0, 0, 1] });
    return sp.implantTool.implants.length;
  });
  console.log('implantes:', nImpl, (await page.textContent('#im-table')).replace(/\s+/g, ' ').slice(0, 400));
  if (nImpl < 3) fail('implantes colocados');
  const st = await page.evaluate(() => window.surgiplan.implantTool.implants.map((i) => [i.check.minWallMm, i.check.boneFraction, i.check.status]));
  console.log('verificações:', JSON.stringify(st));
  if (!(st[2][0] >= 1.5 && st[2][1] > 97 && st[2][2] === 'ok')) fail('implante no corpo da mandíbula devia estar bem');
  await page.click('#im-guide'); await idle(); await page.waitForTimeout(300);
  if (await page.isDisabled('#im-stl-guide')) fail('guia de perfuração');
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; for (const i of [0, 1, 2]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } });
  // vista da arcada inferior de cima, com o crânio cortado acima da mandíbula
  await page.evaluate(() => { const v = window.surgiplan.viewer; v.setClipping([{ axis: 2, value: -30, keepBelow: true }]); v.frame([-50, -95, -70], [50, 0, -20]); v.setView('superior'); });
  await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/x-02-implantes.png' });
  await page.evaluate(() => window.surgiplan.viewer.setClipping([]));

  // ---- 3. panorâmica
  await page.click('#pa-open'); await idle(); await page.waitForTimeout(300);
  const pano = await page.evaluate(() => ({ open: !document.getElementById('pano-pop').classList.contains('hidden'), w: document.getElementById('pa-canvas').width, h: document.getElementById('pa-canvas').height }));
  console.log('panorâmica:', JSON.stringify(pano), await page.textContent('#pa-info'));
  if (!pano.open || pano.w < 300) fail('panorâmica');
  await page.screenshot({ path: out + '/x-03-panoramica.png' });
  // clicar na plataforma do implante 3 na panorâmica leva o cursor 3D até ela
  const target = await page.evaluate(() => {
    const sp = window.surgiplan, im = sp.implantTool.implants[2], pano = sp.panoTool.pano, cv = document.getElementById('pa-canvas');
    const r = cv.getBoundingClientRect(), sc = Math.min(r.width / cv.width, r.height / cv.height);
    let best = 1e9, bu = 0;
    pano.pts.forEach((q, i) => { const d = Math.hypot(q[0] - im.p[0], q[1] - im.p[1]); if (d < best) { best = d; bu = i; } });
    const k = cv.width / pano.width, v = (pano.zMax - im.p[2]) / pano.step;
    return { x: r.left + (r.width - cv.width * sc) / 2 + bu * k * sc, y: r.top + (r.height - cv.height * sc) / 2 + v * k * sc, p: im.p };
  });
  await page.mouse.click(target.x, target.y);
  const cw = await page.evaluate(() => { const s = window.surgiplan.state, v = s.volume; return [0, 1, 2].map((a) => v.origin[a] + s.cursor[a] * v.spacing[a]); });
  const dz = Math.abs(cw[2] - target.p[2]), dxy = Math.hypot(cw[0] - target.p[0], cw[1] - target.p[1]);
  console.log('clique na panorâmica → cursor', cw.map((x) => x.toFixed(1)).join(' '), 'implante', target.p.map((x) => x.toFixed(1)).join(' '));
  if (dz > 2 || dxy > 4) fail('clique na panorâmica não corresponde ao ponto 3D');
  await page.fill('#pa-thick', '4'); await page.dispatchEvent('#pa-thick', 'input'); await page.waitForTimeout(400);
  await page.click('#pa-close');

  // ---- 4. comparar planos A/B
  await page.click('#cmp-a'); await page.waitForTimeout(800);
  const hA = await page.evaluate(() => window.surgiplan.state.history.filter((h) => !h.undone).length);
  await page.click('#btn-undo'); await idle();
  await page.click('#cmp-b'); await page.waitForTimeout(800);
  const tbl = (await page.textContent('#cmp-table')).replace(/\s+/g, ' ');
  console.log('A/B:', tbl.slice(0, 500));
  if (!/Tecido removido/.test(tbl) || (await page.locator('#cmp-table img').count()) < 2) fail('tabela A/B');
  await page.click('#cmp-load-a'); await idle(); await page.waitForTimeout(500);
  const back = await page.evaluate(() => ({ h: window.surgiplan.state.history.filter((h) => !h.undone).length, im: window.surgiplan.implantTool.implants.length }));
  console.log('voltar ao A:', JSON.stringify(back), 'esperado', hA);
  if (back.h !== hA || back.im !== nImpl) fail('voltar ao plano A');

  // ---- 5. controlo pós-operatório (TAC pós-op sintética = plano executado com 1 mm de desvio)
  const po = await page.evaluate(async () => {
    const sp = window.surgiplan, s = sp.state, v = s.volume, [nx, ny, nz] = v.dims;
    const post = new Float32Array(s.labels.length);
    const shift = Math.round(1 / v.spacing[0]);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const src = Math.max(0, i - shift) + nx * (j + ny * k);
      const l = s.labels[src];
      post[i + nx * (j + ny * k)] = l === 4 || l === 6 ? 1100 : l === 0 ? -1000 : 40;
    }
    // implantes "reais" no sítio planeado
    for (const im of sp.implantTool.implants)
      for (let t = 0; t <= im.length; t += 0.4) {
        const p = [0, 1, 2].map((a) => im.p[a] + im.axis[a] * t);
        for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) for (let dk = -2; dk <= 2; dk++) {
          const q = [p[0] + di * 0.8, p[1] + dj * 0.8, p[2] + dk * 0.8];
          const d = [0, 1, 2].map((a) => q[a] - p[a]);
          const along = d[0] * im.axis[0] + d[1] * im.axis[1] + d[2] * im.axis[2];
          if (t + along < 0 || t + along > im.length) continue;
          if (Math.hypot(d[0] - im.axis[0] * along, d[1] - im.axis[1] * along, d[2] - im.axis[2] * along) > im.diameter / 2) continue;
          const ii = Math.round((q[0] - v.origin[0]) / v.spacing[0]), jj = Math.round((q[1] - v.origin[1]) / v.spacing[1]), kk = Math.round((q[2] - v.origin[2]) / v.spacing[2]);
          post[ii + nx * (jj + ny * kk)] = 3000;
        }
      }
    const t = sp.postopTool;
    t.post = post;
    t.info = { modality: 'CT', description: 'sintética' };
    t.nmi = 'teste';
    t.run();
    await new Promise((r) => setTimeout(r, 200));
    return true;
  });
  await idle(); await page.waitForTimeout(500);
  const rep = (await page.textContent('#po-report')).replace(/\s+/g, ' ');
  console.log('pós-op:', rep.slice(0, 700));
  const mean = Number((/Toda a zona operada\s*(\d+,\d\d)/.exec(rep) || [])[1]?.replace(',', '.'));
  if (!(mean > 0.2 && mean < 1.6)) fail('desvio pós-operatório devia ser ≈ 1 mm (medido ' + mean + ')');
  if (!/Implante 1/.test(rep)) fail('implantes na comparação pós-op');
  const imp = /Implante 1\s*(\d+,\d) mm/.exec(rep);
  if (!imp || Number(imp[1].replace(',', '.')) > 1.5) fail('posição do implante 1 na TAC pós-op');
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/x-04-posop.png' });
  await page.evaluate(() => window.surgiplan.postopTool.clear());

  // ---- 6. comandos de voz (frases já reconhecidas)
  const vz = await page.evaluate(() => {
    const sp = window.surgiplan, cam = sp.viewer.camera.position.clone();
    sp.voice.handle(['rodar para a esquerda']);
    const moved = cam.distanceTo(sp.viewer.camera.position) > 1;
    sp.voice.handle(['esconder o osso']);
    const bone = sp.state.defs.find((d) => d.id === 4).visible;
    sp.voice.handle(['mostrar osso']);
    const d0 = sp.viewer.camera.position.distanceTo(sp.viewer.controls.target);
    sp.voice.handle(['aproximar']);
    const d1 = sp.viewer.camera.position.distanceTo(sp.viewer.controls.target);
    sp.voice.handle(['bom dia']);
    return { moved, boneHidden: !bone, boneBack: sp.state.defs.find((d) => d.id === 4).visible, zoom: d1 < d0, heard: document.getElementById('voice-heard').textContent };
  });
  console.log('voz:', JSON.stringify(vz));
  if (!vz.moved || !vz.boneHidden || !vz.boneBack || !vz.zoom) fail('comandos de voz');
  // relatório inclui implantes e A/B
  const log = await page.evaluate(() => window.surgiplan.state.notes.join(' '));
  if (!/Implante|Molde em espelho/.test(log)) fail('notas do plano');
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
