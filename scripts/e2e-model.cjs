// Teste no browser da etapa «Modelo» (atlas anatómico do pescoço ajustado ao fantoma).
// Pré-requisitos: npm run build && npx vite preview --port 4173. Uso: node scripts/e2e-model.cjs <pasta-capturas>
const { chromium } = require('playwright');
const path = require('path');
const out = process.argv[2];
const window_timings = (t) => t.filter(([k]) => /neckModel|model/.test(k));
const check = (ok, msg) => { if (!ok) throw new Error('falhou: ' + msg); console.log('ok:', msg); };
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 180000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.structDefs.length && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 180000 });
  // detalhe sub-voxel feito no processo de malhas (osso, corpo e vasos com contraste)
  await page.waitForFunction(() => window.surgiplan.lastSubVox.has(4) && window.surgiplan.lastSubVox.has(1), null, { timeout: 60000 }).catch(() => {});
  const sv = await page.evaluate(() => [...window.surgiplan.lastSubVox].map(([k, v]) => `${k}:${v.moved}/${v.total}:${v.meanShiftMm.toFixed(2)}${v.iso !== undefined ? '@' + Math.round(v.iso) : ''}`));
  console.log('sub-voxel |', sv.join(' '));
  check(sv.some((x) => x.startsWith('4:')) && sv.some((x) => x.startsWith('1:')), 'detalhe sub-voxel no osso e no corpo');
  // refazer as malhas com a mesma imagem: a procura sub-voxel é reaproveitada (memória no processo de malhas)
  await page.evaluate(() => { window.surgiplan.lastSubVox.clear(); const c = document.getElementById('p-subvox'); c.checked = false; c.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const c = document.getElementById('p-subvox'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await page.waitForFunction(() => window.surgiplan.lastSubVox.has(4), null, { timeout: 60000 }).catch(() => {});
  const reused = await page.evaluate(() => window.surgiplan.lastSubVox.get(4)?.reused ?? -1);
  console.log('sub-voxel reaproveitado no osso |', reused);
  check(reused > 0.9, 'memória da procura sub-voxel reaproveitada ao refazer o osso');
  await page.click('.rail-btn[data-tab="modelo"]');
  check(await page.isVisible('#md-run'), 'etapa Modelo visível');
  await page.click('#md-run'); await idle();
  const sum = (await page.textContent('#md-summary')).replace(/\s+/g, ' ');
  console.log('resumo |', sum.slice(0, 400));
  check(/da imagem/.test(sum) && /por relação/.test(sum), 'resumo com origens');
  const rows = await page.$$eval('#md-table tr[data-id]', (r) => r.length);
  check(rows > 60, `tabela com ${rows} estruturas`);
  const vis = await page.evaluate(() => window.surgiplan.modelTool.visibleCount());
  check(vis > 20, `${vis} estruturas desenhadas`);
  await page.click('#view-buttons button[data-view="lateral-d"]');
  await page.evaluate(() => { const c = document.getElementById('md-only'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'model-only-lat.png') });
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'model-only-ant.png') });
  // clique numa linha (vago dto.) → cursor e destaque
  await page.click('#md-table tr[data-id="vagus:R"]');
  const cur = await page.evaluate(() => [...window.surgiplan.state.cursor]);
  console.log('cursor', cur);
  // marco corrigido à mão: o cursor passa a ser o hioide
  await page.click('#md-lm-box summary');
  await page.click('#md-lm button[data-lm="Hy"]'); await idle();
  const hy = await page.evaluate(() => window.surgiplan.modelTool.model.landmarks.find((l) => l.key === 'Hy').source);
  check(hy === 'manual', 'marco à mão');
  await page.click('#md-lm button[data-lm="Hy"][data-act="clear"]'); await idle();
  // converter em estruturas do plano
  const before = await page.evaluate(() => window.surgiplan.state.structDefs.length);
  await page.evaluate(() => { const c = document.getElementById('md-only'); c.checked = false; c.dispatchEvent(new Event('change')); });
  await page.click('#md-to-struct'); await idle();
  const after = await page.evaluate(() => window.surgiplan.state.structDefs.filter((d) => /\(modelo\)/.test(d.name)).map((d) => d.name));
  console.log('estruturas do modelo:', after.length, after.slice(0, 6).join(' | '));
  check(after.length > 8 && (await page.evaluate(() => window.surgiplan.state.structDefs.length)) > before, 'estruturas criadas');
  await page.screenshot({ path: path.join(out, 'model-panel.png') });
  // variantes
  await page.click('#md-var-box summary');
  const vt = (await page.textContent('#md-variants')).replace(/\s+/g, ' ');
  console.log('variantes |', vt.slice(0, 300));
  check(/subclávia direita aberrante/.test(vt) && /Bifurcação/.test(vt), 'variantes listadas');
  await page.selectOption('#md-nonrec', 'sim'); await idle();
  const nr = await page.evaluate(() => window.surgiplan.modelTool.model.structures.find((s) => s.id === 'rln:R').name);
  check(/NÃO recorrente/.test(nr), 'recorrente direito não recorrente forçado');
  await page.selectOption('#md-nonrec', 'auto'); await idle();
  // estruturas em risco: tiroidectomia total simulada
  await page.click('#md-risk-box summary');
  await page.click('#md-risk'); await idle();
  check(/Ainda não há/.test(await page.textContent('#md-risk-out')), 'sem plano: aviso');
  await page.evaluate(async () => {
    document.getElementById('tx-extent').value = 'total';
    await window.surgiplan.proceduresTool.thyroidectomy();
  });
  await idle();
  // o modelo segue o plano: risco recalculado sem premir «Calcular», tiroide ressecada retirada do modelo
  await page.waitForFunction(() => window.surgiplan.modelTool.risk !== null, null, { timeout: 30000 }).catch(() => {});
  const follow = await page.evaluate(() => ({ risk: !!window.surgiplan.modelTool.risk, removed: [...window.surgiplan.modelTool.removed], partial: [...window.surgiplan.modelTool.partial], top: (window.surgiplan.modelTool.risk || []).filter((r) => r.removedFrac > 0.2).map((r) => r.id + ':' + r.removedFrac.toFixed(2)) }));
  console.log('seguir o plano |', JSON.stringify(follow));
  check(follow.risk && [...follow.removed, ...follow.partial].some((id) => /^thy:/.test(id)), 'risco automático após a operação e lobo da tiroide do modelo marcado como ressecado');
  // modo bloco: estruturas em risco no passo
  await page.evaluate(() => { document.body.classList.add('or-mode'); window.surgiplan.orTool.go(1); });
  await page.waitForFunction(() => document.getElementById('or-risk').textContent.length > 0, null, { timeout: 30000 }).catch(() => {});
  const orr = (await page.textContent('#or-risk')).replace(/\s+/g, ' ');
  console.log('modo bloco |', orr.slice(0, 240));
  check(/Em risco neste passo/.test(orr) && /recorrente/i.test(orr), 'modo bloco mostra o recorrente em risco no passo');
  await page.evaluate(() => document.body.classList.remove('or-mode'));
  // desfazer: o modelo volta (tiroide de novo desenhada)
  await page.evaluate(() => window.surgiplan.undo());
  await page.waitForFunction(() => window.surgiplan.modelTool.risk === null, null, { timeout: 30000 }).catch(() => {});
  check(await page.evaluate(() => window.surgiplan.modelTool.removed.size === 0 && window.surgiplan.modelTool.partial.size === 0 && window.surgiplan.modelTool.risk === null), 'desfazer repõe o modelo');
  await page.evaluate(() => window.surgiplan.redo());
  await page.waitForFunction(() => window.surgiplan.modelTool.risk !== null, null, { timeout: 30000 }).catch(() => {});
  if (!(await page.isVisible('#md-risk'))) await page.click('.rail-btn[data-tab="modelo"]');
  await page.click('#md-risk'); await idle();
  const risk = await page.evaluate(() => window.surgiplan.modelTool.risk.filter((r) => r.status !== 'afastada').map((r) => `${r.name}:${r.status}:${Math.round(r.pInField * 100)}`));
  console.log('risco |', risk.slice(0, 12).join(' | '));
  check(risk.some((r) => /recorrente/.test(r)) && risk.some((r) => /Paratiroide/.test(r)), 'recorrente e paratiroides em risco na tiroidectomia');
  // níveis e espaços
  await page.click('#md-lv-box summary');
  await page.click('#md-levels'); await idle();
  const lv = await page.evaluate(() => window.surgiplan.modelTool.levels.map((l) => l.key));
  console.log('níveis |', lv.join(' '));
  check(lv.includes('IIA dta.') && lv.includes('VI'), 'níveis do modelo');
  await page.click('#md-sp-box summary');
  await page.click('#md-spaces'); await idle();
  const sp = await page.evaluate(() => window.surgiplan.modelTool.spaces.map((s) => `${s.id}:${s.volumeMl.toFixed(0)}:${(s.tumorFrac * 100).toFixed(0)}`));
  console.log('espaços |', sp.join(' '));
  check(sp.length === 7, 'espaços fasciais');
  await page.evaluate(() => { const c = document.getElementById('md-only'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'model-levels-spaces.png') });
  await page.click('#md-spaces-clear');
  await page.click('#md-levels-clear');
  // registo de exatidão: cursor 4 mm ao lado do vago
  await page.click('#md-acc-box summary');
  await page.evaluate(() => {
    const m = window.surgiplan.modelTool.model, v = m.structures.find((s) => s.id === 'vagus:R');
    const p = v.pts[Math.floor(v.pts.length / 2)];
    const vol = window.surgiplan.state.volume, w = [p[0] - 4, p[1], p[2]];
    window.surgiplan.state.cursor = [0, 1, 2].map((a) => Math.round((w[a] - vol.origin[a]) / vol.spacing[a]));
    document.getElementById('md-acc-struct').value = 'vagus:R';
  });
  await page.click('#md-acc-mark');
  const acc = (await page.textContent('#md-acc-out')).replace(/\s+/g, ' ');
  console.log('exatidão |', acc.slice(0, 200));
  check(/Nervo vago/.test(acc), 'registo de exatidão');
  // modo de estudo
  await page.click('#md-study-box summary');
  await page.click('#md-study-next');
  const q = await page.textContent('#md-study-out');
  check(/Onde está/.test(q), 'pergunta de estudo');
  await page.click('#md-study-answer');
  check(/Pontuação: [01]\/1/.test(await page.textContent('#md-study-out')), 'resposta corrigida');
  // exportação glb
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#md-glb')]);
  const f = path.join(out, 'modelo.glb');
  await dl.saveAs(f);
  const buf = require('fs').readFileSync(f);
  check(buf.slice(0, 4).toString() === 'glTF' && buf.length > 100000, `glb exportado (${(buf.length / 1e6).toFixed(1)} MB)`);
  // relatório com a secção do modelo
  const rep = await page.evaluate(() => window.surgiplan.modelTool.reportHtml());
  check(/Estruturas em risco no plano/.test(rep) && /Variantes/.test(rep), 'secção do relatório');
  console.log('tempos', JSON.stringify([...window_timings(await page.evaluate(() => [...window.surgiplan.analysis.timings]))]));
  console.log('errors', errors);
  check(!errors.length, 'sem erros na consola');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
