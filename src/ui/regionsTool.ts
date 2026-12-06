import { thyroidAnalysis, zoneVoxels, type ThyroidReport } from '../core/thyroid';
import { parotidAnalysis, planeSheetVoxels, type ParotidReport, type Side } from '../core/parotid';
import { oropharynxAnalysis, type OroReport } from '../core/oropharynx';
import { sinonasalAnalysis, type SinonasalReport } from '../core/sinonasal';
import type { RegionInput } from '../core/hnCommon';
import { rasterTube } from '../core/oncology';
import { meshLabel } from '../core/meshing';
import { mergeMeshes, segmentMesh } from '../core/fibula';
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface RegionsDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string; critical?: boolean; overwrite?: boolean }) => Promise<number | null>;
  /** exposição transoral calculada no cartão da laringe (se houver) */
  exposure: () => { rating: string; reasons: string[] } | null;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  goTo: (p: Vec3) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
const est = (s: string) => `<span class="lx-unc" title="Trajeto estimado a partir de marcos: não se vê na TAC">${s} <i>?</i></span>`;
const ok = (b: boolean | null) => (b === null ? '<span class="muted">?</span>' : b ? '✔' : '✘');

/**
 * Cartões regionais (Oncologia): tiroide/paratiroides, parótida, orofaringe (TORS) e seios
 * perinasais/base do crânio. Cada um analisa a TAC, mostra os trajetos/zonas em 3D e pode gravá-los
 * como estruturas (entram no relatório, na exportação STL/RTSTRUCT e nos alertas de proximidade).
 */
export class RegionsTool {
  thyroid: ThyroidReport | null = null;
  parotid: ParotidReport | null = null;
  oro: OroReport | null = null;
  sino: SinonasalReport | null = null;

  constructor(private d: RegionsDeps) {
    $('ty-run').onclick = () => this.run('ty', () => this.runThyroid());
    $('ty-save').onclick = () => void this.saveThyroid();
    $('pa-run').onclick = () => this.run('pa', () => this.runParotid());
    $('pa-save').onclick = () => void this.saveParotid();
    $('op-run').onclick = () => this.run('op', () => this.runOro());
    $('op-save').onclick = () => void this.saveOro();
    $('sn-run').onclick = () => this.run('sn', () => this.runSino());
    $('sn-save').onclick = () => void this.saveSino();
  }

  private input(): RegionInput | null {
    const vol = this.d.volume(), labels = this.d.labels();
    if (!vol || !labels) return null;
    return { vol, labels, structs: this.d.structs(), names: this.d.names(), midX: this.d.midX() };
  }

  private run(prefix: string, f: () => void) {
    if (!this.input()) return this.d.toast('Abra um exame e segmente os tecidos primeiro.');
    this.d.busy(true, 'A analisar…');
    setTimeout(() => {
      try {
        for (const p of ['ty', 'pa', 'op', 'sn']) if (p !== prefix) this.d.viewer.clearCustom(p + '-');
        f();
        ($(prefix + '-save') as HTMLButtonElement).disabled = false;
      } catch (e) {
        $(prefix + '-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
      } finally {
        this.d.busy(false);
      }
    }, 20);
  }

  private tube(name: string, pts: Vec3[], r: number, color: string) {
    const segs = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
      const n: Vec3 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L, (b[2] - a[2]) / L];
      segs.push(segmentMesh(a, b, n, n, r, 10));
    }
    if (segs.length) this.d.viewer.setCustomMesh(name, mergeMeshes(segs), color, 0.95, true);
  }

  private voxMesh(name: string, vox: number[], color: string, opacity: number, xray = true) {
    const v = this.d.volume()!;
    if (!vox.length) return this.d.viewer.setCustomMesh(name, null);
    const m = new Uint8Array(v.dims[0] * v.dims[1] * v.dims[2]);
    for (const i of vox) m[i] = 1;
    this.d.viewer.setCustomMesh(name, meshLabel(m, v.dims, v.spacing, v.origin, [1], 1), color, opacity, xray);
  }

  // ---------------------------------------------------------------- tiroide
  runThyroid() {
    const r = (this.thyroid = thyroidAnalysis(this.input()!));
    this.d.viewer.clearCustom('ty-');
    for (const n of r.nerves) this.tube('ty-nlr-' + n.side, n.points, 1.2, '#facc15');
    this.voxMesh('ty-ptg', zoneVoxels(this.d.volume()!, r.parathyroids), '#fb923c', 0.55);
    this.voxMesh('ty-vi', r.centralVoxels, '#38bdf8', 0.18);
    this.d.viewer.setView('anterior');
    const t = r.trachea;
    const lobeRows = r.lobes.map((l) => row(l.name, `${fmt(l.volumeMl, 1)} ml · ${fmt(l.ccMm)} × ${fmt(l.trMm)} × ${fmt(l.apMm)} mm`)).join('');
    const nod = r.nodules.map((n) => row(esc(n.name), `${fmt(n.volumeMl, 1)} ml · ${fmt(n.maxMm)} mm · lobo ${n.lobe}`)).join('');
    const rs = r.retro;
    const cls = r.approach.approach === 'cervical' ? 'ok' : 'warn';
    $('ty-report').innerHTML =
      `<table class="tbl">${row('Volume total', `<b>${fmt(r.totalMl, 1)} ml</b>`)}${lobeRows}${nod}</table>` +
      `<p class="ck-h">Traqueia</p>` +
      (t
        ? `<table class="tbl">${row('Desvio máximo', `${fmt(Math.abs(t.maxDeviationMm), 1)} mm ${t.deviationSide === '—' ? '' : 'para a ' + t.deviationSide} (z ${fmt(t.deviationZ)})`)}${row('Área mínima', `${fmt(t.minAreaMm2)} mm² vs ${fmt(t.refAreaMm2)} mm² — <b class="${t.narrowingPct >= 50 ? 'warnc' : ''}">${fmt(t.narrowingPct)} % de redução</b>`)}${row('Diâmetros no ponto mais estreito', `${fmt(t.minTransverseMm, 1)} × ${fmt(t.minApMm, 1)} mm · ${esc(t.pattern)}`)}${row('Extensão com redução ≥ 25 %', `${fmt(t.stenosisLengthMm)} mm`)}</table>`
        : '<p class="muted small">Traqueia não seguida.</p>') +
      `<p class="ck-h">Extensão retroesternal</p><table class="tbl">${row('Classificação', esc(rs.grade))}${rs.inletZ !== null ? row('Abertura torácica', `z ${fmt(rs.inletZ)} (${esc(rs.inletSource)})`) : ''}${rs.present ? row('Abaixo da fúrcula', `${fmt(rs.volumeBelowMl, 1)} ml (${fmt(rs.pctBelow)} %) · ${fmt(rs.depthBelowMm)} mm de profundidade · largura ${fmt(rs.widthBelowMm)} mm${rs.inletWidthMm ? ` vs abertura ${fmt(rs.inletWidthMm)} mm` : ''}`) + row('Mediastino posterior', rs.posteriorMediastinum ? '<b class="warnc">sim</b>' : 'não') : ''}</table>` +
      `<div class="alert ${cls} small"><b>Via: ${esc(r.approach.approach)}</b><ul>${r.approach.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` +
      `<p class="ck-h">Nervos laríngeos recorrentes ${est('')}</p><table class="tbl">${r.nerves.map((n) => row(n.side === 'dta' ? 'Direito' : 'Esquerdo', `glândula a ${fmt(n.glandMm, 1)} mm${n.noduleMm !== null ? ` · nódulo a ${fmt(n.noduleMm, 1)} mm` : ''}<br><span class="muted">${esc(n.note)}</span>`)).join('')}</table>` +
      `<p class="small">Paratiroides: ${r.parathyroids.length} zonas prováveis (laranja) — superiores na face posterior do terço superior, inferiores junto ao polo inferior. ${est('estimadas')}</p>` +
      `<p class="ck-h">Compartimento central (nível VI)</p><p class="small">${fmt(r.centralMl, 1)} ml de gordura/partes moles entre as carótidas, de ${esc(r.centralBounds.top)} (z ${fmt(r.centralBounds.zTop)}) a ${esc(r.centralBounds.bottom)} (z ${fmt(r.centralBounds.zBottom)}) — azul no 3D.</p>` +
      (r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : '') +
      `<p class="muted small">Os nervos e as paratiroides não se veem na TAC: use neuromonitorização e identificação visual.</p>`;
    this.d.log(`Tiroide: ${fmt(r.totalMl, 1)} ml${t ? ` · traqueia −${fmt(t.narrowingPct)} %, desvio ${fmt(Math.abs(t.maxDeviationMm), 1)} mm` : ''} · ${esc(rs.grade)} · via ${esc(r.approach.approach)}`);
  }

  async saveThyroid() {
    const r = this.thyroid, v = this.d.volume();
    if (!r || !v) return;
    let n = 0;
    for (const nv of r.nerves) if (await this.d.addStructure(nv.name, rasterTube(v, nv.points, 1.5), { color: '#facc15', critical: true, source: 'estimado', overwrite: true })) n++;
    for (const p of r.parathyroids) if (await this.d.addStructure(p.name, zoneVoxels(v, [p]), { color: '#fb923c', source: 'estimado', overwrite: true })) n++;
    if (await this.d.addStructure('Compartimento central (nível VI)', r.centralVoxels, { color: '#38bdf8', source: 'geométrico', overwrite: true })) n++;
    this.d.toast(`${n} estruturas criadas (nervos, paratiroides, nível VI).`, true);
  }

  // ---------------------------------------------------------------- parótida
  runParotid() {
    const v = ($('pa-side') as HTMLSelectElement).value;
    const r = (this.parotid = parotidAnalysis(this.input()!, v === 'auto' ? undefined : (v as Side)));
    const vol = this.d.volume()!;
    this.d.viewer.clearCustom('pa-');
    this.voxMesh('pa-sup', r.superficialVoxels, '#60a5fa', 0.35);
    this.voxMesh('pa-deep', r.deepVoxels, '#a78bfa', 0.35);
    this.voxMesh('pa-plane', planeSheetVoxels(vol, r), '#facc15', 0.7);
    this.d.viewer.setView(r.side === 'direita' ? 'lateral-d' : 'lateral-e');
    const t = r.tumor;
    const riskCls = r.nerveRisk === 'baixo' ? 'ok' : 'warn';
    $('pa-report').innerHTML =
      `<table class="tbl">${row('Parótida ' + r.side, `${fmt(r.glandMl, 1)} ml · lobo superficial ${fmt(r.superficialMl, 1)} ml (azul) · profundo ${fmt(r.deepMl, 1)} ml (violeta)`)}${row('Plano do nervo facial', `${est('lateral à veia retromandibular')} — ${esc(r.rmvSource)}`)}` +
      (t
        ? row('Tumor', `${fmt(t.volumeMl, 1)} ml · ${fmt(t.maxMm)} mm · <b>${esc(t.location)}</b>`) +
          row('Relação com o plano', t.planeMm >= 0 ? `${fmt(t.planeMm, 1)} mm lateral ao plano` : `atravessa o plano (${fmt(-t.planeMm, 1)} mm medial)`) +
          row('Lobo profundo / parafaríngeo', `${fmt(t.deepPct)} % / ${fmt(t.parapharyngealPct)} %`) +
          (t.nerveMm !== null ? row('Trajeto do nervo (estrutura)', `${fmt(t.nerveMm, 1)} mm`) : '') +
          (t.skinMm !== null ? row('Pele', `${fmt(t.skinMm, 1)} mm`) : '')
        : '') +
      `</table><div class="alert ${riskCls} small"><b>${esc(r.surgery)}</b><br>Risco para o nervo facial: <b>${r.nerveRisk}</b><ul>${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` +
      (r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : '');
    this.d.log(`Parótida ${r.side}: ${t ? esc(t.location) + ' · ' : ''}${esc(r.surgery)} · risco do nervo ${r.nerveRisk}`);
  }

  async saveParotid() {
    const r = this.parotid, v = this.d.volume();
    if (!r || !v) return;
    const s = r.side === 'direita' ? 'dta.' : 'esq.';
    await this.d.addStructure(`Plano do nervo facial ${s} (estimado)`, planeSheetVoxels(v, r), { color: '#facc15', critical: true, source: 'estimado', overwrite: true });
    this.d.toast('Plano do nervo facial gravado como estrutura.', true);
  }

  // ---------------------------------------------------------------- orofaringe
  runOro() {
    const ex = this.d.exposure();
    const r = (this.oro = oropharynxAnalysis(this.input()!, ex ? { exposureDifficult: ex.rating === 'difícil', exposureNote: `exposição ${ex.rating} (cartão da laringe)` } : {}));
    this.d.viewer.clearCustom('op-');
    for (const l of r.lingual) this.tube('op-ling-' + l.side, l.points, 1.3, '#ef4444');
    this.d.viewer.setView('lateral-d');
    const vcls = r.verdict === 'TORS possível' ? 'ok' : r.verdict === 'TORS a confirmar' ? 'warn' : 'no';
    $('op-report').innerHTML =
      `<div class="lx-verdict ${vcls}"><b>${r.verdict}</b> · ${esc(r.main)} (${r.side}) · ${fmt(r.maxMm)} mm</div>` +
      `<table class="tbl">${row('Subsítios', r.subsites.map((s) => `${esc(s.subsite)} ${s.pct} %`).join(' · '))}` +
      r.ica.map((c) => row(`Carótida interna ${c.side}.`, `tumor a <b>${fmt(c.tumorMm, 1)} mm</b> · mucosa a ${fmt(c.mucosaMm, 1)} mm${c.retropharyngeal ? ' · <b class="warnc">retrofaríngea</b>' : ''}`)).join('') +
      r.lingual.map((l) => row(`Artéria lingual ${l.side}.`, `${est(fmt(l.tumorMm, 1) + ' mm')}`)).join('') +
      row('Margem profunda disponível', r.deepMarginMm === null ? '—' : `${fmt(r.deepMarginMm, 1)} mm antes da carótida`) +
      row('Mandíbula / pré-vertebral', `${fmt(r.mandibleMm, 1)} mm / ${fmt(r.prevertebralMm, 1)} mm`) +
      `</table><p class="ck-h">Critérios</p><table class="tbl lx-crit">${r.criteria.map((c) => `<tr><td>${ok(c.ok)}</td><td>${esc(c.text)}${c.detail ? ` <span class="muted">(${esc(c.detail)})</span>` : ''}</td></tr>`).join('')}</table>` +
      `<div class="alert ${r.bleeding.risk === 'baixo' ? 'ok' : 'warn'} small"><b>Risco hemorrágico ${r.bleeding.risk}</b>: ${r.bleeding.reasons.map(esc).join(' ')}<br>${esc(r.ligation)}</div>` +
      `<ul class="small">${r.approach.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` +
      (r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : '') +
      (ex ? '' : '<p class="muted small">Calcule a exposição transoral no cartão da laringe para avaliar o acesso.</p>');
    this.d.log(`Orofaringe: ${esc(r.main)} · ${r.verdict} · risco hemorrágico ${r.bleeding.risk}`);
  }

  async saveOro() {
    const r = this.oro, v = this.d.volume();
    if (!r || !v) return;
    for (const l of r.lingual) await this.d.addStructure(`Artéria lingual ${l.side}. (trajeto estimado)`, rasterTube(v, l.points, 1.5), { color: '#ef4444', critical: true, source: 'estimado', overwrite: true });
    this.d.toast('Artérias linguais estimadas gravadas como estruturas.', true);
  }

  // ---------------------------------------------------------------- seios perinasais
  runSino() {
    const r = (this.sino = sinonasalAnalysis(this.input()!));
    this.d.viewer.clearCustom('sn-');
    for (const n of r.opticNerve) if (n.points.length) this.tube('sn-opt-' + n.side, n.points, 1.8, '#facc15');
    for (const c of r.ica) if (c.points.length) this.tube('sn-ica-' + c.side, c.points, 2.4, '#ef4444');
    this.voxMesh('sn-orb', r.orbitVoxels, '#fde68a', 0.25);
    this.d.viewer.setView('anterior');
    const fe = { sim: 'ok', 'com limites': 'warn', não: 'no' } as const;
    $('sn-report').innerHTML =
      `<table class="tbl">${row('Subsítios', r.subsites.map((s) => `${esc(s.subsite)} ${s.pct} %`).join(' · '))}${row('Volume', `${fmt(r.tumorMl, 1)} ml`)}` +
      r.orbit.map((o) => row(`Órbita ${o.side}.`, `${esc(o.grade)} · ${fmt(o.contactMm, 1)} mm${o.fatPct ? ` · ${o.fatPct} % na gordura` : ''}`)).join('') +
      row('Base do crânio', `${esc(r.skullBase.grade)}${r.skullBase.contactMm !== null ? ` · ${fmt(r.skullBase.contactMm, 1)} mm` : ''}`) +
      r.opticNerve.map((n) => row(`Nervo ótico ${n.side}.`, n.source === 'estimado' ? est(fmt(n.tumorMm, 1) + ' mm') : `${fmt(n.tumorMm, 1)} mm`)).join('') +
      r.ica.map((c) => row(`Carótida interna ${c.side}.`, c.source === 'estimada' ? est(fmt(c.tumorMm, 1) + ' mm') : `${fmt(c.tumorMm, 1)} mm`)).join('') +
      `</table><p class="ck-h">Corredores endoscópicos</p><table class="tbl">${r.corridors.map((c) => `<tr><td><span class="lx-verdict ${fe[c.feasible]}">${c.feasible}</span></td><td><b>${esc(c.name)}</b><br><span class="small">${esc(c.why)}</span></td></tr>`).join('')}</table>` +
      (r.openApproach.length ? `<div class="alert warn small"><b>Limites da via endoscópica</b><ul>${r.openApproach.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '') +
      (r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : '') +
      `<p class="muted small">Globos: ${r.globes.map((g) => `${g.side}. ${g.source}`).join(', ')}. A RM distingue tumor de secreções retidas e avalia a dura/periórbita.</p>`;
    this.d.log(`Seios perinasais: ${esc(r.main)} · ${esc(r.skullBase.grade)} · ${r.corridors.map((c) => esc(c.name)).join(', ') || 'sem corredor endoscópico'}`);
  }

  async saveSino() {
    const r = this.sino, v = this.d.volume();
    if (!r || !v) return;
    for (const n of r.opticNerve) if (n.points.length) await this.d.addStructure(`Nervo ótico ${n.side}. (trajeto estimado)`, rasterTube(v, n.points, 2), { color: '#facc15', critical: true, source: 'estimado', overwrite: true });
    for (const c of r.ica) if (c.points.length) await this.d.addStructure(`Carótida interna intracraniana ${c.side}. (estimada)`, rasterTube(v, c.points, 2.5), { color: '#ef4444', critical: true, source: 'estimado', overwrite: true });
    this.d.toast('Trajetos estimados gravados como estruturas.', true);
  }

  reset() {
    this.thyroid = this.parotid = this.oro = this.sino = null;
    for (const p of ['ty', 'pa', 'op', 'sn']) {
      this.d.viewer.clearCustom(p + '-');
      $(p + '-report').innerHTML = '';
      ($(p + '-save') as HTMLButtonElement).disabled = true;
    }
  }

  summary(): string {
    const parts: string[] = [];
    if (this.thyroid) parts.push(`Tiroide ${fmt(this.thyroid.totalMl, 1)} ml · ${this.thyroid.retro.grade} · via ${this.thyroid.approach.approach}.`);
    if (this.parotid) parts.push(`Parótida ${this.parotid.side}: ${this.parotid.surgery} (risco do nervo ${this.parotid.nerveRisk}).`);
    if (this.oro) parts.push(`Orofaringe (${this.oro.main}): ${this.oro.verdict}, risco hemorrágico ${this.oro.bleeding.risk}.`);
    if (this.sino) parts.push(`Seios perinasais (${this.sino.main}): ${this.sino.skullBase.grade}.`);
    return parts.join(' ');
  }
}
