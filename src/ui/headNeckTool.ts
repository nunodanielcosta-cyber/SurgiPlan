import { oralCavityAnalysis, type OralReport } from '../core/oralCavity';
import { HN_SITES, tnmSuggestion, type HnSite, type TnmNode, type TnmResult } from '../core/tnm';
import { levelKeys, neckDissectionPlan, type NeckSidePlan } from '../core/neckPlan';
import { pittsburgh, skullBaseAnalysis, type SkullBaseReport, type TemporalInput } from '../core/lateralSkullBase';
import { faceReference, faceZone, skinPlan, submandibularAnalysis, type SkinHistology } from '../core/skinGland';
import { pedicleGeometry, rankFreeFlaps, rankRecipients } from '../core/freeFlapPlan';
import { loadOutcomes, OUTCOME_REGIONS, outcomesCSV, outcomeStats, REGION_FIELDS, saveOutcomes, type OutcomeRecord, type OutcomeRegion } from '../core/outcomes';
import { airwayPlan, type AirwayPlan } from '../core/airwayPlan';
import { analyzeDefect, recipientVessels } from '../core/reconstruction';
import { neckLevels } from '../core/oncology';
import { meshLabel } from '../core/meshing';
import { mergeMeshes, segmentMesh } from '../core/fibula';
import { idsMatching, posOf, voxelsOf, type RegionInput } from '../core/hnCommon';
import type { Diff } from '../core/edits';
import type { ThyroidReport } from '../core/thyroid';
import type { OroReport } from '../core/oropharynx';
import type { ParotidReport } from '../core/parotid';
import type { SinonasalReport } from '../core/sinonasal';
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface HeadNeckDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  depth: () => Uint16Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  /** adenopatias confirmadas ou suspeitas (deteção assistida) */
  nodes: () => { center: Vec3; longAxisMm: number; side: 'dta.' | 'esq.' | 'mediano'; level: string; confirmed: boolean; suspicious: boolean }[];
  activeDiffs: () => Diff[];
  cursorLPS: () => Vec3 | null;
  regions: () => { thyroid: ThyroidReport | null; oro: OroReport | null; parotid: ParotidReport | null; sino: SinonasalReport | null };
  larynxT: () => string | null;
  runAI: (ids: string[]) => Promise<void>;
  rerunSino: () => void;
  setFibulaSegments: (n: number) => void;
  patientName: () => string;
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string; critical?: boolean; overwrite?: boolean; opacity?: number }) => Promise<number | null>;
  checklistChanged: () => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  goTo: (p: Vec3) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
const ul = (a: string[]) => (a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
const num = (id: string) => {
  const v = ($(id) as HTMLInputElement).value;
  return v === '' ? undefined : Number(v);
};
const chk = (id: string) => ($(id) as HTMLInputElement).checked;

const LEVEL_COLORS: Record<string, string> = { IA: '#fde68a', IB: '#fcd34d', II: '#86efac', IIA: '#86efac', IIB: '#4ade80', III: '#7dd3fc', IV: '#60a5fa', V: '#f9a8d4', VA: '#f9a8d4', VB: '#f472b6', VI: '#c4b5fd' };
const PREFIXES = ['oc-', 'nd-', 'sb-', 'ff-'];
const AI_MODELS = ['head_glands_cavities', 'headneck_bones_vessels'];

const TB_FLAGS: [keyof TemporalInput, string][] = [
  ['middleEar', 'Ouvido médio'], ['mastoid', 'Mastoide'], ['medialWall', 'Parede medial'], ['cochlea', 'Cóclea'], ['petrousApex', 'Ápex petroso'],
  ['carotidCanal', 'Canal carotídeo'], ['jugularForamen', 'Forâmen jugular'], ['dura', 'Dura'], ['tmj', 'ATM'], ['parotid', 'Parótida'], ['facialParesis', 'Paresia facial'], ['nodes', 'Gânglios'],
];

/**
 * Cartões de cabeça e pescoço (3.ª série): cavidade oral e mandíbula, esvaziamento por subsítio,
 * base do crânio lateral e osso temporal, pele/melanoma e submandibular, retalho livre com pedículo,
 * TNM global, plano de via aérea, relatório MDT por região e registo de resultados.
 */
export class HeadNeckTool {
  oral: OralReport | null = null;
  skull: SkullBaseReport | null = null;
  tnm: (TnmResult & { site: HnSite }) | null = null;
  airway: AirwayPlan | null = null;
  neck: NeckSidePlan[] | null = null;
  private lastPlan = '';

  constructor(private d: HeadNeckDeps) {
    for (const id of ['nd-site', 'tnm-site']) $(id).innerHTML = HN_SITES.map((s) => `<option>${s}</option>`).join('');
    $('out-region').innerHTML = OUTCOME_REGIONS.map((r) => `<option>${r}</option>`).join('');
    $('tb-flags').innerHTML = TB_FLAGS.map(([k, l]) => `<label><input type="checkbox" data-tb="${k}" /> ${l}</label>`).join(' ');
    $('oc-run').onclick = () => this.run('oc', () => this.runOral());
    $('oc-fibula').onclick = () => this.toFibula();
    $('nd-run').onclick = () => this.run('nd', () => this.runNeck());
    $('sb-run').onclick = () => this.run('sb', () => this.runSkull());
    $('tb-run').onclick = () => this.runTemporal();
    $('sk-run').onclick = () => this.runSkin();
    $('sm-run').onclick = () => this.run('sk', () => this.runSubmand());
    $('tnm-run').onclick = () => this.runTnm();
    $('ap-run').onclick = () => this.runAirway();
    $('ff-run').onclick = () => this.run('ff', () => this.runFlap());
    $('mdt-open').onclick = () => void this.mdt(($('mdt-region') as HTMLSelectElement).value);
    $('sn-ai').onclick = () => void this.aiThenSino();
    $('out-region').onchange = () => this.renderFields();
    $('out-save').onclick = () => this.saveOutcome();
    $('out-csv').onclick = () => this.exportCSV();
    this.renderFields();
    this.renderStats();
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
        f();
      } catch (e) {
        $(prefix + '-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
      } finally {
        this.d.busy(false);
      }
    }, 20);
  }

  private clear3D() {
    for (const p of PREFIXES) this.d.viewer.clearCustom(p);
    for (const p of ['ty-', 'pa-', 'op-', 'sn-']) this.d.viewer.clearCustom(p);
  }

  private sphere(name: string, c: Vec3, r: number, color: string) {
    const segs = [segmentMesh([c[0], c[1], c[2] - r], [c[0], c[1], c[2] + r], [0, 0, 1], [0, 0, 1], r, 14)];
    this.d.viewer.setCustomMesh(name, mergeMeshes(segs), color, 0.9, true);
  }
  private line(name: string, a: Vec3, b: Vec3, r: number, color: string) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
    const n: Vec3 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L, (b[2] - a[2]) / L];
    this.d.viewer.setCustomMesh(name, mergeMeshes([segmentMesh(a, b, n, n, r, 10)]), color, 0.95, true);
  }
  private voxMesh(name: string, vox: Iterable<number>, color: string, opacity: number) {
    const v = this.d.volume()!;
    const m = new Uint8Array(v.dims[0] * v.dims[1] * v.dims[2]);
    let any = false;
    for (const i of vox) {
      m[i] = 1;
      any = true;
    }
    this.d.viewer.setCustomMesh(name, any ? meshLabel(m, v.dims, v.spacing, v.origin, [1], 1) : null, color, opacity, true);
  }

  // ---------------------------------------------------------------- cavidade oral
  runOral() {
    const r = (this.oral = oralCavityAnalysis(this.input()!, { priorRT: chk('oc-rt'), doiOverrideMm: num('oc-doi') ?? null }));
    this.clear3D();
    const inp = this.input()!;
    const tum = voxelsOf(inp.structs, idsMatching(inp.names, /tumor|neoplasia|lesão/i));
    const m = r.mandible;
    if (m && m.resection !== 'nenhuma') {
      // zona óssea a ressecar (aproximação): mandíbula a ≤ 15 mm do tumor
      const mand = voxelsOf(inp.structs, idsMatching(inp.names, /^mandíbula|mandible/i));
      const tp = tum.filter((_, q) => q % 4 === 0).map((i) => posOf(inp.vol, i));
      const reach = m.resection === 'segmentar' ? 15 : 10;
      const sel = mand.filter((i, q) => {
        if (q % 1) return false;
        const p = posOf(inp.vol, i);
        if (m.resection === 'marginal' && p[2] < Math.max(...tp.map((t) => t[2])) - 8 - m.boneInvasionMm - 5) return false;
        return tp.some((t) => Math.abs(t[0] - p[0]) < reach && Math.abs(t[1] - p[1]) < reach + 6);
      });
      this.voxMesh('oc-bone', sel, m.resection === 'segmentar' ? '#ef4444' : '#f59e0b', 0.55);
    }
    this.d.viewer.setView('oblíqua');
    ($('oc-fibula') as HTMLButtonElement).disabled = !(m && m.fibulaSegments);
    const tCls = /T4|T3/.test(r.t.t) ? 'warnc' : '';
    $('oc-report').innerHTML =
      `<p><b class="${tCls}" style="font-size:1.4em">${r.t.t}</b> sugerido · ${esc(r.subsite)} (${r.side}${r.crossesMidline ? ', cruza a linha média' : ''})</p>` +
      `<table class="tbl">${row('Dimensão / volume', `${fmt(r.maxMm)} mm · ${fmt(r.volumeMl, 1)} ml`)}${row('DOI', `<b>${fmt(r.doiMm, 1)} mm</b> <span class="muted">(${esc(r.doiSource)})</span>`)}${row('Espessura / exofítico', `${fmt(r.thicknessMm, 1)} / ${fmt(r.exophyticMm, 1)} mm`)}` +
      (m ? row('Mandíbula', `${esc(m.pattern)} · ${m.distMm > 0 ? `a ${fmt(m.distMm, 1)} mm` : `${fmt(m.boneInvasionMm, 1)} mm dentro do osso`} · altura ${fmt(m.heightMm)} mm`) + row('Mandibulectomia', `<b>${m.resection}</b>${m.residualMm !== null && m.resection === 'marginal' ? ` · ficam ≈ ${fmt(m.residualMm)} mm` : ''}${m.segmentMm ? ` · segmento ≈ ${fmt(m.segmentMm)} mm → fíbula ${m.fibulaSegments} seg.` : ''}`) : '') +
      `</table>${m ? ul(m.reasons) : ''}<p class="ck-h">Porquê ${r.t.t}</p>${ul(r.t.why)}${r.t.uncertain.length ? `<p class="muted small">${r.t.uncertain.map(esc).join(' ')}</p>` : ''}${ul(r.margins)}${r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : ''}`;
    ($('tnm-site') as HTMLSelectElement).value = 'cavidade oral';
    ($('tnm-t') as HTMLInputElement).value = r.t.t;
    ($('nd-site') as HTMLSelectElement).value = 'cavidade oral';
    ($('nd-t') as HTMLSelectElement).value = r.t.t === 'T4b' ? 'T4b' : r.t.t;
    ($('nd-sub') as HTMLInputElement).value = r.subsite;
    ($('nd-mid') as HTMLInputElement).checked = r.crossesMidline;
    this.lastPlan = m ? `mandibulectomia ${m.resection}` : 'sem mandibulectomia';
    this.d.log(`Cavidade oral: ${r.t.t} · ${esc(r.subsite)} · DOI ${fmt(r.doiMm, 1)} mm${m ? ` · mandíbula: ${esc(m.pattern)} → ${m.resection}` : ''}`);
  }

  private toFibula() {
    const n = this.oral?.mandible?.fibulaSegments;
    if (!n) return;
    this.d.setFibulaSegments(n);
    this.d.toast(`Plano da fíbula: ${n} segmento(s), segmento previsto ≈ ${this.oral!.mandible!.segmentMm} mm. Defina as osteotomias da mandíbula e gere o plano no separador Cirurgia.`, true);
  }

  // ---------------------------------------------------------------- esvaziamento
  private tnmNodes(): TnmNode[] {
    return this.d.nodes().filter((n) => n.confirmed || n.suspicious).map((n) => ({ longAxisMm: n.longAxisMm, side: n.side, level: n.level, ene: chk('tnm-ene') }));
  }
  private tumorSide(): 'dta.' | 'esq.' | 'mediano' {
    const s = this.oral?.side ?? this.skull?.side ?? (this.d.regions().oro?.side as string | undefined) ?? null;
    if (s === 'direito') return 'dta.';
    if (s === 'esquerdo') return 'esq.';
    if (s === 'mediano' || s === 'bilateral') return 'mediano';
    const inp = this.input();
    if (inp) {
      const t = voxelsOf(inp.structs, idsMatching(inp.names, /tumor/i)).filter((_, q) => q % 7 === 0).map((i) => posOf(inp.vol, i));
      if (t.length) {
        const x = t.reduce((a, p) => a + p[0], 0) / t.length - inp.midX;
        return Math.abs(x) < 5 ? 'mediano' : x < 0 ? 'dta.' : 'esq.';
      }
    }
    return 'mediano';
  }

  runNeck() {
    const site = ($('nd-site') as HTMLSelectElement).value as HnSite;
    const nodes = this.d.nodes().filter((n) => n.confirmed || n.suspicious);
    const p = neckDissectionPlan({
      site, t: ($('nd-t') as HTMLSelectElement).value, subsite: ($('nd-sub') as HTMLInputElement).value,
      nodes: nodes.map((n) => ({ side: n.side, level: n.level, longAxisMm: n.longAxisMm })), tumorSide: this.tumorSide(), crossesMidline: chk('nd-mid'), doiMm: this.oral?.doiMm ?? null,
    });
    this.neck = p.sides;
    this.clear3D();
    let shown = 0;
    if (chk('nd-show')) {
      const inp = this.input()!, depth = this.d.depth();
      if (depth && inp.structs) {
        try {
          const lv = neckLevels(inp.vol, inp.labels, inp.structs, depth, inp.names, inp.midX);
          const keys = levelKeys(p.sides, [...lv.keys()]);
          for (const k of keys) {
            this.voxMesh('nd-' + k, lv.get(k)!, LEVEL_COLORS[k.split(' ')[0].toUpperCase()] ?? '#a3a3a3', 0.3);
            shown++;
          }
          this.d.viewer.setView('lateral-d');
        } catch (e) {
          this.d.toast((e as Error).message);
        }
      }
    }
    const side = (s: NeckSidePlan) =>
      `<p class="ck-h">${s.side === 'dta.' ? 'Direito' : 'Esquerdo'} (${s.role}) — <b>${s.dissection}</b>${s.levels.length ? `: ${s.levels.join(', ')}` : ''}</p>` +
      (s.levels.length ? `<p class="small">Risco oculto estimado: ${s.levels.map((l) => `${l} ${s.risk[l] ?? 0} %`).join(' · ')}</p>` : '') +
      ul(s.reasons) +
      (s.preserve.length ? `<p class="small ok">Preservar: ${s.preserve.map(esc).join('; ')}</p>` : '') +
      (s.sacrifice.length ? `<p class="small warnc">Sacrificar: ${s.sacrifice.map(esc).join('; ')}</p>` : '');
    $('nd-report').innerHTML = `<p class="small">${nodes.length} gânglio(s) suspeito(s)/confirmado(s) usado(s) da deteção de adenopatias.${shown ? ` ${shown} nível(is) em 3D.` : ''}</p>` + p.sides.map(side).join('') + (p.notes.length ? `<p class="muted small">${p.notes.map(esc).join(' ')}</p>` : '') + '<p class="muted small">Grave os níveis como estruturas no cartão «Tumor e oncologia» (mapa de níveis) para o relatório e a exportação.</p>';
    this.d.log(`Esvaziamento proposto (${esc(site)}): ` + p.sides.filter((s) => s.levels.length).map((s) => `${s.side} ${s.dissection} ${s.levels.join(',')}`).join(' · '));
  }

  // ---------------------------------------------------------------- base do crânio
  runSkull() {
    const r = (this.skull = skullBaseAnalysis(this.input()!));
    this.clear3D();
    for (const l of r.landmarks) this.sphere('sb-' + l.name, l.p, 2.2, l.estimated ? '#fbbf24' : '#22d3ee');
    this.d.viewer.setView('lateral-' + (r.side === 'esquerdo' ? 'e' : 'd') as 'lateral-d');
    $('sb-report').innerHTML =
      `<p><b style="font-size:1.2em">${esc(r.compartment)}</b> · ${r.side} · ${fmt(r.maxMm)} mm · ${fmt(r.volumeMl, 1)} ml${r.carotidDisplaced !== 'não' ? ` · carótida deslocada para ${r.carotidDisplaced === 'anterior' ? 'a frente' : 'trás'}` : ''}</p>` +
      `<table class="tbl">${r.distances.map((x) => row(esc(x.name), `${x.mm === null ? '—' : x.mm <= 1 ? '<b class="warnc">contacto</b>' : fmt(x.mm, 1) + ' mm'}${x.note ? ` <span class="muted">${esc(x.note)}</span>` : ''}`)).join('')}</table>` +
      `<p class="ck-h">Abordagens</p><table class="tbl">${r.approaches.map((a) => row(`${esc(a.name)}`, `<b class="${a.fit === 'preferida' ? 'ok' : a.fit === 'não indicada' ? 'muted' : ''}">${a.fit}</b> — ${esc(a.why)}`)).join('')}</table>` +
      (r.notes.length ? `<div class="alert warn small">${r.notes.map(esc).join('<br>')}</div>` : '') +
      '<p class="muted small">Marcos a amarelo são estimados (segmente-os com IA ou à mão para medir a sério); a ciano, estruturas segmentadas.</p>';
    this.lastPlan = r.approaches.find((a) => a.fit === 'preferida')?.name ?? '';
    this.d.log(`Base do crânio: ${esc(r.compartment)} ${r.side} · carótida ${fmt(r.distances[0].mm, 1)} mm · ${esc(this.lastPlan)}`);
  }

  runTemporal() {
    const f: Record<string, unknown> = { boneErosion: ($('tb-erosion') as HTMLSelectElement).value, softTissueMm: num('tb-soft') ?? 0 };
    for (const el of document.querySelectorAll<HTMLInputElement>('[data-tb]')) f[el.dataset.tb!] = el.checked;
    const r = pittsburgh(f as unknown as TemporalInput);
    $('tb-report').innerHTML = `<p><b style="font-size:1.3em">${r.t}${r.n}</b> · estádio ${r.stage} (Pittsburgh)</p>${ul(r.why)}<table class="tbl">${row('Ressecção', esc(r.resection))}${row('Nervo facial', esc(r.facialNerve))}</table><p class="ck-h">Associar</p>${ul(r.addOns)}<p class="ck-h">Reconstrução</p>${ul(r.reconstruction)}`;
    this.lastPlan = /\((\w+)\)/.exec(r.resection)?.[1] ?? '';
    this.d.log(`Osso temporal: ${r.t}${r.n} estádio ${r.stage} · ${esc(r.resection.split(':')[0])}`);
  }

  // ---------------------------------------------------------------- pele / submandibular
  runSkin() {
    const inp = this.input();
    const p = this.d.cursorLPS();
    const zone = inp && p ? faceZone(p, faceReference(inp)) : 'pescoço';
    const r = skinPlan({
      histology: ($('sk-hist') as HTMLSelectElement).value as SkinHistology, diameterMm: num('sk-diam') ?? 10, breslowMm: num('sk-breslow'),
      ulcerated: chk('sk-ulc'), perineural: chk('sk-pni'), poorlyDifferentiated: chk('sk-poor'), recurrent: chk('sk-poor'),
    }, zone);
    $('sk-report').innerHTML =
      `<table class="tbl">${row('Zona', `${esc(r.zone)}${r.hZone ? ' · <b class="warnc">zona H</b>' : ''}${p ? '' : ' <span class="muted">(sem cursor: assumido pescoço)</span>'}`)}${r.t ? row('T', r.t) : ''}${row('Risco', r.risk)}${row('Margem clínica', `${r.marginMm[0] === r.marginMm[1] ? r.marginMm[0] : r.marginMm.join('–')} mm → defeito ≈ <b>${r.defectMm} mm</b>`)}${row('Técnica', esc(r.technique))}` +
      `${row('Gânglio sentinela', `${r.sentinel.indicated ? '<b>sim</b>' : 'não'} — ${esc(r.sentinel.why)}`)}${r.sentinel.indicated ? row('Bacias prováveis', r.sentinel.basins.map(esc).join(' · ')) : ''}</table>` +
      `<p class="ck-h">Retalho local</p>${ul(r.flaps)}${r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : ''}`;
    this.d.log(`Pele: ${esc(r.zone)} · margem ${r.marginMm.join('–')} mm · defeito ${r.defectMm} mm${r.sentinel.indicated ? ' · sentinela' : ''}`);
  }

  runSubmand() {
    const r = submandibularAnalysis(this.input()!);
    $('sk-report').innerHTML =
      `<p class="ck-h">Glândula submandibular ${r.side}</p><table class="tbl">${row('Glândula / tumor', `${fmt(r.glandMl, 1)} ml / ${fmt(r.tumorMl, 1)} ml · ${fmt(r.tumorMaxMm)} mm`)}${row('Confinado à glândula', r.confined ? 'sim' : '<b class="warnc">não</b>')}${row('Mandíbula', `${fmt(r.toMandibleMm, 1)} mm`)}${row('Cirurgia', esc(r.operation))}</table>` +
      `<table class="tbl">${r.nerves.map((n) => row(esc(n.name), `<b class="${n.risk === 'alto' ? 'warnc' : ''}">${n.risk}</b> — ${esc(n.how)}`)).join('')}</table>${r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' ')}</p>` : ''}`;
    this.d.log(`Submandibular ${r.side}: ${r.confined ? 'confinado' : 'extracapsular'} · ${esc(r.operation.split(' (')[0])}`);
  }

  // ---------------------------------------------------------------- retalho livre
  runFlap() {
    const inp = this.input()!;
    const diffs = this.d.activeDiffs();
    if (!diffs.length) throw new Error('Ainda não há ressecções simuladas: faça a ressecção (Oncologia/Cirurgia) primeiro.');
    const def = analyzeDefect(inp.vol, inp.labels, diffs, inp.midX);
    if (!def) throw new Error('As alterações não removeram tecido.');
    const raw = inp.structs ? recipientVessels(inp.vol, inp.structs, inp.names, def) : [];
    const vessels = rankRecipients(raw, { priorRT: chk('ff-rt') });
    this.clear3D();
    // artéria recetora preferida e ponto do vaso mais próximo do centro do defeito
    const art = vessels.find((v) => v.kind === 'artéria');
    let bp: Vec3 | null = null;
    if (art && inp.structs) {
      let bd = Infinity;
      for (const i of voxelsOf(inp.structs, new Set([art.id])).filter((_, q) => q % 3 === 0)) {
        const p = posOf(inp.vol, i);
        const d = Math.hypot(p[0] - def.centroid[0], p[1] - def.centroid[1], p[2] - def.centroid[2]);
        if (d < bd) { bd = d; bp = p; }
      }
    }
    const geo0 = bp ? pedicleGeometry(def.centroid, bp, 0) : null;
    const r = rankFreeFlaps(def, vessels, { bmi: num('ff-bmi'), peripheralVascularDisease: chk('ff-pvd'), wantImplants: chk('ff-impl'), priorNeckRT: chk('ff-rt'), pathMm: geo0?.pathMm ?? null });
    const best = r[0];
    let geo = '';
    if (bp && art && geo0) {
      const g = pedicleGeometry(def.centroid, bp, best.flap.pedicleMm);
      this.line('ff-pedicle', def.centroid, bp, 1.3, g.ok ? '#22c55e' : '#ef4444');
      this.sphere('ff-def', def.centroid, 3, '#f472b6');
      geo = row('Pedículo até ' + esc(art.name), `linha reta ${g.straightMm} mm · trajeto ≈ ${g.pathMm} mm + 20 mm de ansa · ${esc(best.flap.name)}: ${best.flap.pedicleMm} mm → <b class="${g.ok ? 'ok' : 'warnc'}">folga ${g.spareMm} mm</b>`);
    }
    const vrow = vessels.slice(0, 5).map((v, i) => `${i < 2 ? '<b>' : ''}${esc(v.name)}${i < 2 ? '</b>' : ''} ${fmt(v.distMm)} mm · ${v.anastomosis}${v.note ? ` <span class="muted">— ${esc(v.note)}</span>` : ''}`).join('<br>');
    $('ff-report').innerHTML =
      `<table class="tbl">${row('Defeito', `${fmt(def.volumeCm3, 1)} cm³${def.boneVolumeCm3 > 1 ? ` · osso ${fmt(def.boneLengthMm)} mm` : ''}${best.paddle ? ` · ilha ≈ ${best.paddle.lengthMm} × ${best.paddle.widthMm} mm` : ''}${def.throughAndThrough ? ' · transfixivo' : ''}`)}${row('Vasos recetores', vrow || 'sem vasos segmentados')}${geo}</table>` +
      `<table class="tbl"><tr><th>Retalho</th><th>Pontos</th><th>A favor / contra</th></tr>${r.slice(0, 5).map((x, i) => `<tr><td>${i === 0 ? '<b>' : ''}${esc(x.flap.name)}${i === 0 ? '</b>' : ''}</td><td>${x.score}</td><td>${x.fits.map((f) => `<span class="ok">✓ ${esc(f)}</span>`).join('<br>')}${x.issues.length ? '<br>' : ''}${x.issues.map((f) => `<span class="warnc">✕ ${esc(f)}</span>`).join('<br>')}</td></tr>`).join('')}</table>`;
    this.d.log(`Retalho livre: ${esc(best.flap.name)} (${best.score}) · pedículo necessário ${fmt(best.pedicleNeedMm)} mm`);
  }

  // ---------------------------------------------------------------- TNM
  private currentT(site: HnSite): string | null {
    const typed = ($('tnm-t') as HTMLInputElement).value.trim();
    if (typed) return typed.toUpperCase().replace(/^([CP]?)T/, 'T');
    if (site === 'cavidade oral' && this.oral) return this.oral.t.t;
    if (site === 'laringe' || site === 'hipofaringe') return this.d.larynxT();
    return null;
  }
  runTnm() {
    const site = ($('tnm-site') as HTMLSelectElement).value as HnSite;
    const t = this.currentT(site);
    if (!t) return void ($('tnm-report').innerHTML = '<div class="alert warn small">Indique o T (ou analise a região primeiro).</div>');
    const r = tnmSuggestion(site, t, this.tnmNodes(), this.tumorSide(), { m: ($('tnm-m') as HTMLSelectElement).value, age: num('tnm-age') });
    this.tnm = { ...r, site };
    $('tnm-report').innerHTML = `<p><b style="font-size:1.4em">${r.t} ${r.n} ${r.m}</b> · estádio <b>${r.stage}</b> <span class="muted">(${esc(site)}, sugerido)</span></p>${ul(r.why)}<p class="muted small">${r.caveats.map(esc).join(' ')}</p>`;
    ($('out-pt') as HTMLInputElement).placeholder = r.t;
    ($('out-pn') as HTMLInputElement).placeholder = r.n;
    ($('out-stage') as HTMLInputElement).placeholder = r.stage;
    this.d.log(`TNM sugerido (${esc(site)}): ${r.t}${r.n}${r.m} · estádio ${r.stage}`);
  }

  // ---------------------------------------------------------------- via aérea
  runAirway() {
    const region = ($('ap-region') as HTMLSelectElement).value as 'tiroide' | 'orofaringe' | 'cavidade oral';
    const R = this.d.regions();
    if (region === 'tiroide' && !R.thyroid) return void ($('ap-report').innerHTML = '<div class="alert warn small">Analise a tiroide primeiro (cartão «Tiroide e paratiroides»): a traqueia medida define o tubo.</div>');
    if (region === 'orofaringe' && !R.oro) return void ($('ap-report').innerHTML = '<div class="alert warn small">Analise a orofaringe primeiro (cartão TORS).</div>');
    if (region === 'cavidade oral' && !this.oral) return void ($('ap-report').innerHTML = '<div class="alert warn small">Analise a cavidade oral primeiro.</div>');
    const oro = R.oro;
    const minLumen = oro?.lumen.length ? Math.min(...oro.lumen.map((l) => Math.PI * l.halfW * Math.max(1, (l.yMax - l.yMin) / 2))) : null;
    const mall = ($('ap-mall') as HTMLSelectElement).value;
    const p = (this.airway = airwayPlan({
      region,
      trachea: R.thyroid?.trachea ?? null,
      retrosternal: R.thyroid ? { present: R.thyroid.retro.present, posteriorMediastinum: R.thyroid.retro.posteriorMediastinum, belowArch: !!R.thyroid.retro.belowArch } : null,
      oro: region === 'orofaringe' && oro ? { tumorMl: oro.tumorMl, minLumenMm2: minLumen !== null ? Math.round(minLumen) : null, baseOfTongue: /base/i.test(oro.main), bilateral: oro.side === 'bilateral' || oro.crossesMidline, freeFlap: chk('ap-flap'), priorRT: chk('ap-rt') } : null,
      oral: region === 'cavidade oral' && this.oral ? { segmental: this.oral.mandible?.resection === 'segmentar', freeFlap: chk('ap-flap'), bilateralNeck: this.oral.crossesMidline, floorOfMouthAnterior: this.oral.subsite === 'pavimento da boca' && this.oral.side === 'mediano' } : null,
      mallampati: mall ? (Number(mall) as 1) : undefined, mouthOpeningMm: num('ap-mouth'), neckRT: chk('ap-rt'), stridor: chk('ap-stridor'),
    }));
    const cls = p.difficulty === 'alto' ? 'warn' : p.difficulty === 'moderado' ? 'warn' : 'ok';
    $('ap-report').innerHTML =
      `<div class="alert ${cls} small"><b>Risco de intubação difícil: ${p.difficulty}</b> — ${esc(p.intubation)}${ul(p.reasons)}</div>` +
      `<table class="tbl">${p.tube ? row('Tubo', esc(p.tube.note)) : ''}${row('Traqueotomia', `<b>${p.tracheostomy.recommended}</b> — ${p.tracheostomy.why.map(esc).join(' ')}`)}${row('Extubação', p.extubation.map(esc).join(' '))}</table><p class="muted small">Passou para a lista de verificação (Bloco).</p>`;
    this.d.checklistChanged();
    this.d.log(`Via aérea (${region}): risco ${p.difficulty} · ${esc(p.intubation)} · traqueotomia ${p.tracheostomy.recommended}`);
  }

  // ---------------------------------------------------------------- IA (globos, nervos óticos, carótida interna)
  private async aiThenSino() {
    if (!this.d.volume()) return this.d.toast('Abra um exame primeiro.');
    await this.d.runAI(AI_MODELS);
    const n = [...this.d.names().values()];
    const found = ['Globo|eye', 'ótico|optic', 'carótida interna|internal carotid'].filter((re) => n.some((x) => new RegExp(re, 'i').test(x)));
    this.d.toast(found.length ? `IA: ${found.length}/3 grupos (globos, nervos óticos, carótida interna) segmentados — a repetir a análise.` : 'IA sem resultado: mantêm-se os trajetos estimados.', !!found.length);
    this.d.rerunSino();
  }

  // ---------------------------------------------------------------- relatório MDT por região
  async mdt(region: string) {
    const R = this.d.regions();
    const v = this.d.viewer;
    const has: Record<string, unknown> = { ty: R.thyroid, pa: R.parotid, op: R.oro, sn: R.sino, oc: this.oral, sb: this.skull };
    if (!has[region]) return this.d.toast('Analise primeiro a região no seu cartão (Oncologia).');
    const titles: Record<string, string> = { ty: 'Tiroide e paratiroides', pa: 'Parótida', op: 'Orofaringe — cirurgia transoral', sn: 'Seios perinasais e base anterior do crânio', oc: 'Cavidade oral e mandíbula', sb: 'Nasofaringe / parafaríngeo / fossa infratemporal' };
    const shots: { src: string; cap: string }[] = [];
    for (const [view, cap] of [['anterior', 'Anterior'], ['lateral-d', 'Lateral direita'], ['lateral-e', 'Lateral esquerda'], ['oblíqua', 'Oblíqua']] as const) {
      v.setView(view);
      shots.push({ src: v.screenshot(), cap });
    }
    let body = '';
    const T = (rows: [string, string][]) => `<table>${rows.map(([k, x]) => row(k, x)).join('')}</table>`;
    if (region === 'ty') {
      const r = R.thyroid!;
      body = T([['Volume', `${fmt(r.totalMl, 1)} ml (${r.lobes.map((l) => `${l.name} ${fmt(l.volumeMl, 1)}`).join(', ')})`], ['Nódulos', r.nodules.map((n) => `${esc(n.name)} ${fmt(n.maxMm)} mm`).join('; ') || '—'], ['Traqueia', r.trachea ? `desvio ${fmt(Math.abs(r.trachea.maxDeviationMm), 1)} mm · redução ${fmt(r.trachea.narrowingPct)} % · ${fmt(r.trachea.minTransverseMm, 1)} × ${fmt(r.trachea.minApMm, 1)} mm` : '—'], ['Retroesternal', esc(r.retro.grade)], ['Via', `<b>${esc(r.approach.approach)}</b> — ${r.approach.reasons.map(esc).join(' ')}`], ['Nervos recorrentes', r.nerves.map((n) => `${n.side}: glândula a ${fmt(n.glandMm, 1)} mm`).join(' · ') + ' (estimados)']]);
    } else if (region === 'pa') {
      const r = R.parotid!;
      body = T([['Lado', r.side], ['Glândula', `${fmt(r.glandMl, 1)} ml (superficial ${fmt(r.superficialMl, 1)}, profundo ${fmt(r.deepMl, 1)})`], ['Tumor', r.tumor ? `${fmt(r.tumor.maxMm)} mm · ${esc(r.tumor.location)} · ${fmt(r.tumor.deepPct)} % profundo · parafaríngeo ${fmt(r.tumor.parapharyngealPct)} %` : '—'], ['Cirurgia', `<b>${esc(r.surgery)}</b>`], ['Risco do VII', r.nerveRisk], ['Razões', r.reasons.map(esc).join(' ')]]);
    } else if (region === 'op') {
      const r = R.oro!;
      body = T([['Subsítio', `${esc(r.main)} · ${r.side} · ${fmt(r.maxMm)} mm · ${fmt(r.tumorMl, 1)} ml`], ['Carótida', r.ica.map((x) => `${x.side}: tumor ${fmt(x.tumorMm, 1)} mm${x.retropharyngeal ? ' (retrofaríngea!)' : ''}`).join(' · ')], ['Margem profunda', `${fmt(r.deepMarginMm, 1)} mm`], ['Hemorragia', `${r.bleeding.risk} — ${esc(r.ligation)}`], ['Veredito', `<b>${esc(r.verdict)}</b>`], ['Critérios', r.criteria.map((c) => `${c.ok === true ? '✓' : c.ok === false ? '✕' : '?'} ${esc(c.text)}`).join('<br>')]]);
    } else if (region === 'sn') {
      const r = R.sino!;
      body = T([['Subsítio', `${esc(r.main)} · ${fmt(r.tumorMl, 1)} ml`], ['Órbita', r.orbit.map((o) => `${o.side}: ${esc(o.grade)}`).join(' · ')], ['Base do crânio', esc(r.skullBase.grade)], ['Nervo ótico', r.opticNerve.map((n) => `${n.side}: ${fmt(n.tumorMm, 1)} mm (${n.source})`).join(' · ')], ['Carótida interna', r.ica.map((n) => `${n.side}: ${fmt(n.tumorMm, 1)} mm (${n.source})`).join(' · ')], ['Corredores', r.corridors.map((c) => `${esc(c.name)}: ${esc(c.feasible)}`).join('<br>')], ['Via aberta', r.openApproach.map(esc).join(' ') || '—']]);
    } else if (region === 'oc') {
      const r = this.oral!;
      body = T([['T sugerido', `<b>${r.t.t}</b> — ${r.t.why.map(esc).join(' ')}`], ['Subsítio', `${esc(r.subsite)} · ${r.side}`], ['DOI', `${fmt(r.doiMm, 1)} mm (${esc(r.doiSource)})`], ['Mandíbula', r.mandible ? `${esc(r.mandible.pattern)} → <b>${r.mandible.resection}</b>${r.mandible.segmentMm ? ` · segmento ${r.mandible.segmentMm} mm, fíbula ${r.mandible.fibulaSegments} seg.` : ''}` : '—'], ['Margens', r.margins.map(esc).join(' ')]]);
    } else {
      const r = this.skull!;
      body = T([['Compartimento', `<b>${esc(r.compartment)}</b> · ${r.side} · ${fmt(r.maxMm)} mm`], ...r.distances.map((x) => [esc(x.name), `${fmt(x.mm, 1)} mm${x.note ? ' (' + esc(x.note) + ')' : ''}`] as [string, string]), ['Abordagens', r.approaches.map((a) => `${esc(a.name)}: <b>${a.fit}</b>`).join('<br>')]]);
    }
    const extra = [
      this.tnm ? `<h2>TNM sugerido</h2><p><b>${this.tnm.t} ${this.tnm.n} ${this.tnm.m}</b> · estádio ${this.tnm.stage} (${esc(this.tnm.site)})</p>` : '',
      this.neck ? `<h2>Esvaziamento cervical</h2>${T(this.neck.map((s) => [s.side, `${s.dissection}${s.levels.length ? ': ' + s.levels.join(', ') : ''}${s.preserve.length ? ' · preservar ' + s.preserve.slice(0, 3).map(esc).join(', ') : ''}`] as [string, string]))}` : '',
      this.airway ? `<h2>Via aérea</h2><p>Risco ${this.airway.difficulty} · ${esc(this.airway.intubation)} · traqueotomia ${this.airway.tracheostomy.recommended}${this.airway.tube ? ' · ' + esc(this.airway.tube.note) : ''}</p>` : '',
    ].join('');
    const doc = `<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>${esc(titles[region])} — reunião multidisciplinar</title><style>
body{font:11.5px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:12mm}h1{font-size:17px;margin:0}h2{font-size:13px;margin:12px 0 4px;border-bottom:1px solid #999}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #ddd;padding:2px 4px;text-align:left;vertical-align:top}td:first-child{width:28%;color:#333}
.shots{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.shots figure{margin:0}.shots img{width:100%;height:42mm;object-fit:cover;border-radius:4px;background:#111}.shots figcaption{font-size:10px;color:#444}.muted{color:#555}
@media print{.noprint{display:none}}</style></head><body>
<p class="noprint"><button onclick="print()">Imprimir / PDF</button></p>
<h1>${esc(titles[region])} — reunião multidisciplinar</h1><p class="muted">${esc(this.d.patientName() || 'Doente')} · ${new Date().toLocaleDateString('pt-PT')}</p>
<h2>Achados e proposta</h2>${body}${extra}
<h2>Imagens</h2><div class="shots">${shots.map((x) => `<figure><img src="${x.src}"><figcaption>${esc(x.cap)}</figcaption></figure>`).join('')}</div>
<p class="muted" style="margin-top:14px;font-size:9.5px">SurgiPlan — apoio ao planeamento. Medições e sugestões a partir da imagem; trajetos de nervos estimados. Confirmar no exame clínico, endoscopia, RM e em reunião.</p>
</body></html>`;
    const w = window.open('', '_blank');
    if (w) {
      w.document.write(doc);
      w.document.close();
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
      a.download = `reuniao-${region}.html`;
      a.click();
    }
    this.d.log(`Relatório MDT: ${esc(titles[region])}`);
  }

  // ---------------------------------------------------------------- registo de resultados
  private renderFields() {
    const region = ($('out-region') as HTMLSelectElement).value as OutcomeRegion;
    $('out-fields').innerHTML = REGION_FIELDS[region]
      .map((f) =>
        f.kind === 'select'
          ? `<label>${esc(f.label)} <select data-out="${f.key}">${f.options!.map((o) => `<option>${esc(o)}</option>`).join('')}</select></label>`
          : f.kind === 'check'
            ? `<label><input type="checkbox" data-out="${f.key}" /> ${esc(f.label)}</label>`
            : `<label>${esc(f.label)} <input ${f.kind === 'number' ? 'type="number" style="width:5em"' : 'style="width:8em"'} data-out="${f.key}" /></label>`,
      )
      .join(' ');
  }

  /** região do registo a partir da última análise */
  suggestRegion(r: OutcomeRegion) {
    ($('out-region') as HTMLSelectElement).value = r;
    this.renderFields();
  }

  private saveOutcome() {
    const region = ($('out-region') as HTMLSelectElement).value as OutcomeRegion;
    const values: OutcomeRecord['values'] = {};
    for (const el of $('out-fields').querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-out]')) {
      const k = el.dataset.out!;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') { if (el.checked) values[k] = true; }
      else if (el.value !== '') values[k] = el instanceof HTMLInputElement && el.type === 'number' ? Number(el.value) : el.value;
    }
    const v = (id: string) => ($(id) as HTMLInputElement).value.trim() || undefined;
    const R = this.d.regions();
    const sugPlan = region === 'tiroide' ? R.thyroid?.approach.approach : region === 'parótida' ? R.parotid?.surgery : region === 'orofaringe' ? R.oro?.verdict : region === 'cavidade oral' ? this.lastPlan : region === 'base do crânio' || region === 'osso temporal' ? this.lastPlan : undefined;
    const rec: OutcomeRecord = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: new Date().toISOString().slice(0, 10), region, code: ($('out-code') as HTMLInputElement).value.trim(), values,
      suggested: { t: this.tnm?.t ?? '', n: this.tnm?.n ?? '', stage: this.tnm?.stage ?? '', plan: sugPlan || undefined },
      actual: { t: v('out-pt'), n: v('out-pn'), stage: v('out-stage'), plan: v('out-plan') },
    };
    const rows = loadOutcomes();
    rows.push(rec);
    saveOutcomes(rows);
    this.d.toast(`Registo guardado (${rows.length} no total).`, true);
    this.renderStats();
  }

  /** preenche o registo a partir de outra análise (ex.: esvaziamento real na TAC pós-operatória) */
  prefill(region: OutcomeRegion, values: Record<string, string | boolean>) {
    this.suggestRegion(region);
    for (const el of $('out-fields').querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-out]')) {
      const v = values[el.dataset.out!];
      if (v === undefined) continue;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v;
      else el.value = String(v);
    }
  }

  renderStats() {
    const rows = loadOutcomes();
    const s = outcomeStats(rows);
    $('out-stats').innerHTML = rows.length ? `<p class="ck-h">Estatísticas</p>${ul(s.lines)}` : '<p class="muted small">Sem registos.</p>';
  }

  private exportCSV() {
    const rows = loadOutcomes();
    if (!rows.length) return this.d.toast('Sem registos para exportar.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + outcomesCSV(rows)], { type: 'text/csv' }));
    a.download = 'surgiplan-resultados.csv';
    a.click();
  }

  summary(): string {
    const p: string[] = [];
    if (this.oral) p.push(`Cavidade oral ${this.oral.t.t}, DOI ${fmt(this.oral.doiMm, 1)} mm${this.oral.mandible ? `, mandibulectomia ${this.oral.mandible.resection}` : ''}`);
    if (this.skull) p.push(`Base do crânio: ${this.skull.compartment}`);
    if (this.tnm) p.push(`TNM ${this.tnm.t}${this.tnm.n}${this.tnm.m} estádio ${this.tnm.stage}`);
    if (this.neck) p.push('Esvaziamento: ' + this.neck.filter((s) => s.levels.length).map((s) => `${s.side} ${s.levels.join(',')}`).join(' / '));
    if (this.airway) p.push(`Via aérea: risco ${this.airway.difficulty}, traqueotomia ${this.airway.tracheostomy.recommended}`);
    return p.join(' · ');
  }

  reset() {
    for (const p of PREFIXES) this.d.viewer.clearCustom(p);
    this.oral = this.skull = this.tnm = this.airway = this.neck = null;
    for (const id of ['oc-report', 'nd-report', 'sb-report', 'tb-report', 'sk-report', 'tnm-report', 'ap-report', 'ff-report']) $(id).innerHTML = '';
    ($('oc-fibula') as HTMLButtonElement).disabled = true;
  }
}
