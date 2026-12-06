// Teste de fumo: fusão de uma 2.ª série (referencial diferente, deslocada) e importação de RTDOSE.
// Uso: node scripts/e2e-fusion.cjs <pasta-tac> <pasta-2a-serie> <rtdose.dcm> <pasta-capturas>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [dir, secDir, doseFile, out] = process.argv.slice(2);
const list = (d) => fs.readdirSync(d).map((f) => path.join(d, f));
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?todas');
  const idle = (t = 400000) => page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: t });
  await page.setInputFiles('#in-files', list(dir));
  await idle();
  await page.click('text=Oblíqua').catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'fusion-before.png') });
  await page.setInputFiles('#fu-files', list(secDir));
  await page.waitForFunction(() => /NMI/.test(document.getElementById('fu-reg-info').textContent), null, { timeout: 300000 });
  console.log('info:', (await page.textContent('#fu-info')).replace(/\s+/g, ' '));
  console.log('registo:', await page.textContent('#fu-reg-info'));
  const p = await page.evaluate(() => ['rx', 'ry', 'rz', 'tx', 'ty', 'tz'].map((k) => Number(document.getElementById('fu-' + k).value)));
  console.log('parâmetros:', p.join(', '), '(esperado ≈ 0,0,0, 6,0,-4)');
  const ok = Math.abs(p[3] - 6) < 1.5 && Math.abs(p[5] + 4) < 1.5 && Math.abs(p[4]) < 1.5;
  await page.screenshot({ path: path.join(out, 'fusion-sec.png') });
  // estrutura para o DVH
  await page.evaluate(async () => {
    const sp = window.surgiplan, v = sp.state.volume, [nx, ny, nz] = v.dims, c = v.dims.map((d) => d / 2), vox = [];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
      if (((i - c[0]) * v.spacing[0]) ** 2 + ((j - c[1]) * v.spacing[1]) ** 2 + ((k - c[2]) * v.spacing[2]) ** 2 < 400) vox.push(i + nx * (j + ny * k));
    await sp.addStructure('Alvo teste', vox, { color: '#e91e63', source: 'pincel' });
  });
  await idle();
  await page.setInputFiles('#fu-dose-file', [doseFile]);
  await page.waitForFunction(() => /Gy/.test(document.getElementById('fu-dose-table').textContent), null, { timeout: 60000 }).catch(async (e) => {
    console.log('falhou; dose-info:', await page.textContent('#fu-dose-info'), '| tabela:', await page.textContent('#fu-dose-table'), '| toast:', await page.evaluate(() => document.getElementById('toast')?.textContent));
    throw e;
  });
  console.log('dose:', (await page.textContent('#fu-dose-info')).replace(/\s+/g, ' '));
  console.log('tabela:', (await page.textContent('#fu-dose-table')).replace(/\s+/g, ' ').slice(0, 400));
  await page.selectOption('#fu-dvh-struct', { index: 0 }).catch(() => {});
  await page.click('#fu-dose-iso');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, 'fusion-dose.png') });
  await page.click('text=Oblíqua').catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'fusion-dose-obl.png') });
  console.log('isodose bbox (mm):', await page.evaluate(() => {
    const f = window.surgiplan.fusionTool, v = window.surgiplan.state.volume, d = f.dose.data, [nx, ny] = v.dims;
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < d.length; i++) if (d[i] >= 60) { const p = [i % nx, Math.floor(i / nx) % ny, Math.floor(i / nx / ny)]; for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], p[a]); mx[a] = Math.max(mx[a], p[a]); } }
    return mn.map((x, a) => ((mx[a] - x + 1) * v.spacing[a]).toFixed(0)).join(' × ');
  }));
  console.log('DVH svg:', await page.locator('#fu-dvh svg').count());
  console.log(ok ? 'REGISTO OK' : 'REGISTO FORA DA TOLERÂNCIA');
  console.log('erros:', errors.length ? errors : 'nenhum');
  await browser.close();
  process.exit(ok && !errors.length ? 0 : 1);
})();
