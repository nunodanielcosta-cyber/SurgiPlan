import type { SalvageReport } from '../core/salvage';
import { orbitDecision, type MaxillectomyReport } from '../core/maxillectomy';
import type { FibulaImplantPlan } from '../core/fibulaImplants';
import type { neckPlannedVsActual } from '../core/neckPostop';
import type { CtvVolume } from '../core/rtAdjuvant';
import type { AnalysisClient } from '../worker/analysisClient';
import { cuttingGuide, mergeMeshes, segmentMesh, toSTL, type FibulaPlan } from '../core/fibula';
import { donorDrills, plateImplantCheck, type PlateImplantReport } from '../core/fibulaPlate';
import type { MeshData } from '../core/surfaceNets';
import type { Viewer3D } from '../viewer/viewer3d';
import { compareExams, followUpSchedule, loadFollowUp, saveFollowUp, type ExamSnapshot } from '../core/followUp';
import { decryptBundle, encryptBundle, mergeBundles, type RegistryBundle } from '../core/registryCrypto';
import { loadOutcomes, saveOutcomes } from '../core/outcomes';
import type { NeckSidePlan } from '../core/neckPlan';
import { tumorGroups, type RegionInput } from '../core/hnCommon';
import type { Diff } from '../core/edits';
import type { Vec3, Volume } from '../core/volume';

export interface HeadNeck4Deps {
  analysis: AnalysisClient;
  viewer: Viewer3D;
  fibulaPlan: () => FibulaPlan | null;
  plate: () => { holes: Vec3[]; holeDirs: Vec3[] } | null;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  depth: () => Uint16Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  activeDiffs: () => Diff[];
  /** esvaziamento proposto (cartão «Esvaziamento por subsítio») */
  neck: () => NeckSidePlan[] | null;
  /** leito operatório (cartão «Leito operatório») */
  bed: () => { bedVoxels: number[]; highRiskVoxels: number[] } | null;
  postOnGrid: () => Float32Array | null;
  fibula: () => { joints: Vec3[]; radiusMm: number } | null;
  implants: () => { list: any[]; restore: (l: any[]) => void };
  nodes: () => { center: Vec3; shortAxisMm: number; volumeMm3: number; level: string }[];
  prefillRegistry: (values: Record<string, string | boolean>) => void;
  registryChanged: () => void;
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string; critical?: boolean; overwrite?: boolean; opacity?: number }) => Promise<number | null>;
  reveal: (el: HTMLElement) => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
const ul = (a: string[]) => (a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
const chk = (id: string) => ($(id) as HTMLInputElement).checked;
const numv = (id: string) => {
  const v = ($(id) as HTMLInputElement).value;
  return v === '' ? null : Number(v);
};
function download(buf: ArrayBuffer, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'model/stl' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const CTV_COLORS: Record<number, string> = { 66: '#dc2626', 60: '#f97316', 54: '#facc15' };

/** Passos por tipo de caso: [rótulo, id do botão/campo]. */
export const CASE_STEPS: Record<string, [string, string][]> = {
  'cavidade oral': [
    ['Analisar cavidade oral (DOI, mandíbula)', 'oc-run'], ['Gânglios cervicais', 'ln-run'], ['TNM', 'tnm-run'], ['Esvaziamento por subsítio', 'nd-run'],
    ['Simular ressecção', 'on-resect'], ['Retalho livre e pedículo', 'ff-run'], ['Segmentos da fíbula', 'fb-seg'], ['Implantes na fíbula', 'im-fibula'],
    ['Via aérea', 'ap-run'], ['Relatório MDT', 'mdt-open'], ['Leito operatório', 'bed-run'], ['CTV adjuvante', 'ctv-run'], ['Registo', 'out-save'], ['Seguimento', 'fu-run'],
  ],
  orofaringe: [
    ['Analisar orofaringe (TORS)', 'op-run'], ['Gânglios cervicais', 'ln-run'], ['TNM', 'tnm-run'], ['Esvaziamento por subsítio', 'nd-run'], ['Simular ressecção', 'on-resect'],
    ['Retalho livre', 'ff-run'], ['Via aérea', 'ap-run'], ['Relatório MDT', 'mdt-open'], ['Leito operatório', 'bed-run'], ['CTV adjuvante', 'ctv-run'], ['Registo', 'out-save'], ['Seguimento', 'fu-run'],
  ],
  laringe: [
    ['Analisar laringe', 'lx-run'], ['Via aérea', 'aw-run'], ['Gânglios cervicais', 'ln-run'], ['TNM', 'tnm-run'], ['Esvaziamento por subsítio', 'nd-run'],
    ['Relatório MDT', 'mdt-open'], ['Laringe pós-operatória', 'lxpo-run'], ['CTV adjuvante', 'ctv-run'], ['Registo', 'out-save'], ['Seguimento', 'fu-run'],
  ],
  tiroide: [['Analisar tiroide', 'ty-run'], ['Gânglios cervicais', 'ln-run'], ['Esvaziamento por subsítio', 'nd-run'], ['Via aérea', 'ap-run'], ['Relatório MDT', 'mdt-open'], ['Registo', 'out-save'], ['Seguimento', 'fu-run']],
  'parótida': [['Analisar parótida', 'pa-run'], ['Gânglios cervicais', 'ln-run'], ['TNM', 'tnm-run'], ['Esvaziamento por subsítio', 'nd-run'], ['Relatório MDT', 'mdt-open'], ['Registo', 'out-save'], ['Seguimento', 'fu-run']],
  'seios / maxila': [
    ['IA das cavidades + seios', 'sn-ai'], ['Analisar seios', 'sn-run'], ['TNM', 'tnm-run'], ['Simular ressecção', 'on-resect'], ['Maxilectomia (Brown) e órbita', 'mx-run'],
    ['Retalho livre', 'ff-run'], ['Relatório MDT', 'mdt-open'], ['Leito operatório', 'bed-run'], ['CTV adjuvante', 'ctv-run'], ['Registo', 'out-save'], ['Seguimento', 'fu-run'],
  ],
  'base do crânio': [['Base do crânio lateral', 'sb-run'], ['Osso temporal (Pittsburgh)', 'tb-run'], ['Gânglios cervicais', 'ln-run'], ['Relatório MDT', 'mdt-open'], ['Registo', 'out-save'], ['Seguimento', 'fu-run']],
  pele: [['Pele / melanoma', 'sk-run'], ['Submandibular', 'sm-run'], ['Gânglios cervicais', 'ln-run'], ['Esvaziamento por subsítio', 'nd-run'], ['Registo', 'out-save'], ['Seguimento', 'fu-run']],
  'recidiva / resgate': [
    ['Gânglios cervicais', 'ln-run'], ['Avaliar resgate (carótida, pré-vertebral)', 'sv-run'], ['Comparar com o exame anterior', 'fu-compare'], ['Simular ressecção', 'on-resect'],
    ['Retalho livre (pescoço irradiado)', 'ff-run'], ['Via aérea', 'ap-run'], ['Relatório MDT', 'mdt-open'], ['Registo', 'out-save'],
  ],
};

/**
 * Cabeça e pescoço (4.ª série): resgate, maxilectomia/órbita, implantes na fíbula, esvaziamento real
 * vs planeado, CTV adjuvante, seguimento, assistente de caso e registo cifrado.
 */
export class HeadNeck4Tool {
  salvage: SalvageReport | null = null;
  maxillectomy: MaxillectomyReport | null = null;
  fibulaPlan: FibulaImplantPlan | null = null;
  ctv: CtvVolume[] | null = null;
  ndpo: ReturnType<typeof neckPlannedVsActual> | null = null;
  caseKind = '';
  plateCheck: PlateImplantReport | null = null;
  private mxMeshes: { guide: MeshData | null; obturator: MeshData | null } = { guide: null, obturator: null };

  constructor(private d: HeadNeck4Deps) {
    $('ca-kind').innerHTML += Object.keys(CASE_STEPS).map((k) => `<option>${esc(k)}</option>`).join('');
    $('ca-kind').onchange = () => this.setCase(($('ca-kind') as HTMLSelectElement).value);
    $('ca-only').onchange = () => this.applyFilter();
    $('sv-run').onclick = () => this.run('sv', () => this.runSalvage());
    $('mx-run').onclick = () => this.run('mx', () => this.runMaxillectomy());
    $('im-fibula').onclick = () => this.run('im-fibula', () => this.runFibulaImplants());
    $('mx-guide').onclick = () => this.run('mx-guide', () => this.runMaxillaGuide());
    $('mx-stl-guide').onclick = () => this.mxMeshes.guide && download(toSTL(this.mxMeshes.guide, 'SurgiPlan maxillectomy guide'), 'surgiplan-guia-maxilectomia.stl');
    $('mx-stl-obt').onclick = () => this.mxMeshes.obturator && download(toSTL(this.mxMeshes.obturator, 'SurgiPlan obturator'), 'surgiplan-obturador.stl');
    $('im-plate').onclick = () => this.run('im-fibula', () => this.runPlateCheck());
    $('im-fibula-guide').onclick = () => this.run('im-fibula', () => this.exportFibulaGuide());
    $('ctv-run').onclick = () => this.run('ctv', () => this.runCTV());
    $('ctv-save').onclick = () => void this.saveCTV();
    $('ndpo-run').onclick = () => this.run('ndpo', () => this.runNeckPostop());
    $('ndpo-reg').onclick = () => this.ndpoToRegistry();
    $('fu-run').onclick = () => this.runSchedule();
    $('fu-save').onclick = () => this.saveExam();
    $('fu-compare').onclick = () => this.compare();
    $('out-export').onclick = () => void this.exportEncrypted();
    ($('out-import') as HTMLInputElement).onchange = (e) => {
      const input = e.target as HTMLInputElement;
      const f = input.files?.[0];
      input.value = '';
      if (f) void this.importEncrypted(f);
    };
    ($('fu-date') as HTMLInputElement).value = new Date().toISOString().slice(0, 10);
  }

  private input(): RegionInput | null {
    const vol = this.d.volume(), labels = this.d.labels();
    if (!vol || !labels) return null;
    return { vol, labels, structs: this.d.structs(), names: this.d.names(), midX: this.d.midX() };
  }

  private async run(prefix: string, f: () => Promise<void> | void) {
    if (!this.input()) return this.d.toast('Abra um exame e segmente os tecidos primeiro.');
    this.d.busy(true, 'A analisar…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      await f();
    } catch (e) {
      $(prefix + '-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
    } finally {
      this.d.busy(false);
    }
  }

  // ------------------------------------------------------------------ assistente de caso
  setCase(kind: string) {
    this.caseKind = kind;
    const steps = CASE_STEPS[kind] ?? [];
    $('ca-steps').innerHTML = steps
      .map(([label, id], i) => `<li><a class="ca-step" data-target="${id}" data-i="${i}">${esc(label)}</a>${document.getElementById(id) ? '' : ' <span class="muted">(indisponível)</span>'}</li>`)
      .join('');
    for (const a of $('ca-steps').querySelectorAll<HTMLElement>('.ca-step')) a.onclick = () => this.goStep(a.dataset.target!);
    this.applyFilter();
  }

  private goStep(id: string) {
    const el = document.getElementById(id);
    if (!el) return;
    const card = el.closest('section') as HTMLElement | null;
    card?.classList.remove('case-hidden');
    this.d.reveal(card ?? el);
    el.classList.add('ca-flash');
    setTimeout(() => el.classList.remove('ca-flash'), 1500);
    (el as HTMLElement).focus?.();
  }

  applyFilter() {
    const only = chk('ca-only') && !!CASE_STEPS[this.caseKind];
    const keep = new Set<HTMLElement>();
    if (only) for (const [, id] of CASE_STEPS[this.caseKind]) {
      const s = document.getElementById(id)?.closest('section') as HTMLElement | null;
      if (s) keep.add(s);
    }
    keep.add($('ca-card'));
    for (const s of document.querySelectorAll<HTMLElement>('#sidebar section.card[data-tab]')) {
      const tab = s.dataset.tab;
      const filterable = tab === 'oncologia' || tab === 'reconstrucao' || tab === 'cirurgia';
      s.classList.toggle('case-hidden', only && filterable && !keep.has(s));
    }
  }

  // ------------------------------------------------------------------ resgate
  async runSalvage() {
    const r = (this.salvage = await this.d.analysis.run('salvage', { previousMl: numv('sv-prev'), intervalDays: numv('sv-days'), priorRT: chk('sv-rt') }));
    const cls = r.resectable === 'provável' ? 'ok' : 'warnc';
    $('sv-report').innerHTML =
      `<table class="tbl">${row('Tumor', `${fmt(r.tumorMl, 1)} ml · maior dimensão ${fmt(r.maxMm)} mm`)}` +
      r.carotid.map((c) => row(esc(c.name), `<b>${fmt(c.maxDeg)}°</b> — ${esc(c.grade)}${c.lengthOver180Mm ? ` · ${fmt(c.lengthOver180Mm)} mm ≥ 180°` : ''}`)).join('') +
      row('Plano pré-vertebral', `${esc(r.prevertebral.status)}${r.prevertebral.distMm !== null ? ` (${fmt(r.prevertebral.distMm, 1)} mm)` : ''}`) +
      row('Base do crânio', r.skullBase.reaches ? '<b class="warnc">atinge</b>' : `margem ${fmt(r.skullBase.marginMm)} mm`) +
      (r.growth ? row('Crescimento', `${fmt(r.growth.previousMl, 1)} → ${fmt(r.growth.currentMl, 1)} ml (${r.growth.pct > 0 ? '+' : ''}${fmt(r.growth.pct)} %)${r.growth.doublingDays ? ` · duplicação ${fmt(r.growth.doublingDays)} dias` : ''}`) : '') +
      row('Ressecabilidade', `<b class="${cls}">${esc(r.resectable)}</b>${r.occlusionTest ? ' · <b class="warnc">teste de oclusão da carótida</b>' : ''}`) +
      `</table>${ul(r.reasons)}<p class="ck-h">Plano</p>${ul(r.plan)}`;
    this.d.log(`<b>Resgate:</b> ${esc(r.resectable)}; carótida ${r.carotid.map((c) => `${c.side} ${c.maxDeg}°`).join(', ') || '—'}; pré-vertebral ${esc(r.prevertebral.status)}.`);
  }

  // ------------------------------------------------------------------ maxilectomia
  async runMaxillectomy() {
    const diffs = this.d.activeDiffs();
    if (!diffs.length) throw new Error('Simule primeiro a maxilectomia (ressecção óssea) em Oncologia/Cirurgia.');
    const r = (this.maxillectomy = await this.d.analysis.run('maxillectomy', { diffs, exenteration: chk('mx-exent') }));
    const o = orbitDecision({ periorbitaInvaded: chk('mx-peri'), extraocularMuscle: chk('mx-muscle'), apex: chk('mx-apex'), globe: chk('mx-globe'), visionPreserved: !chk('mx-blind') });
    $('mx-report').innerHTML =
      `<table class="tbl">${row('Classe de Brown', `<b>${esc(r.label)}</b>`)}${row('Palato removido', `${fmt(r.palateRemovedPct)} % (dta. ${fmt(r.palateSides.dta)} % · esq. ${fmt(r.palateSides.esq)} %)${r.crossesMidline ? ' · cruza a linha média' : ''}`)}` +
      row('Osso removido', `${fmt(r.boneRemovedCm3, 1)} cm³`) +
      row('Pavimento da órbita', `${fmt(r.orbitalFloorCm2, 1)} cm²${r.orbitFloor ? ` — ${esc(r.orbitFloor)}` : ''}`) +
      row('Reconstrução', `<b>${esc(r.reconstruction.first)}</b>${r.reconstruction.alternatives.length ? `<br><span class="muted">alternativas: ${esc(r.reconstruction.alternatives.join('; '))}</span>` : ''}<br>${esc(r.reconstruction.why)}`) +
      row('Órbita', `<b class="${o.decision === 'preservar' ? 'ok' : 'warnc'}">${esc(o.decision)}</b>`) +
      `</table>${ul([...o.why, ...r.notes])}`;
    this.d.log(`<b>Maxilectomia:</b> Brown ${esc(r.label)} → ${esc(r.reconstruction.first)}; órbita: ${esc(o.decision)}.`);
  }

  // ------------------------------------------------------------------ implantes na fíbula
  async runFibulaImplants() {
    const fp = this.d.fibula();
    if (!fp) throw new Error('Planeie primeiro a fíbula (Reconstrução → Retalho de fíbula).');
    const p = (this.fibulaPlan = await this.d.analysis.run('fibulaImplants', { joints: fp.joints, radiusMm: fp.radiusMm }));
    if (!p.implants.length) throw new Error('Segmentos demasiado curtos para implantes (≥ 14 mm por segmento).');
    const imp = this.d.implants();
    const added = p.implants.map((im) => ({ p: im.p, base: im.axis, axis: im.axis, bl: 0, md: 0, diameter: im.diameter, length: im.length }));
    imp.restore([...imp.list, ...added]);
    $('im-fibula-report').innerHTML =
      `<table class="tbl">${p.implants.map((im, i) => row(`Implante ${i + 1} (segmento ${im.segment + 1})`, `Ø ${fmt(im.diameter, 1)} × ${fmt(im.length, 1)} mm · desnível até à crista ${fmt(im.gapMm, 1)} mm`)).join('')}${row('Desnível médio', p.meanGapMm === null ? '—' : `<b>${fmt(p.meanGapMm, 1)} mm</b>`)}</table>${ul(p.advice)}`;
    this.d.toast(`${added.length} implante(s) colocados na fíbula.`, true);
  }

  // ------------------------------------------------------------------ guia da maxila e obturador
  async runMaxillaGuide() {
    const diffs = this.d.activeDiffs();
    if (!diffs.length) throw new Error('Simule primeiro a maxilectomia (ressecção óssea) em Oncologia/Cirurgia.');
    const r = await this.d.analysis.run('maxillaGuide', { diffs });
    this.mxMeshes = { guide: r.guideMesh, obturator: r.obturatorMesh };
    this.d.viewer.clearCustom('mx-');
    this.d.viewer.setCustomMesh('mx-guide', r.guideMesh, '#38bdf8', 0.9);
    this.d.viewer.setCustomMesh('mx-obt', r.obturatorMesh, '#f9a8d4', 0.75);
    r.screws.forEach((p, i) => this.sphere(`mx-screw-${i}`, p, 1.2, '#facc15'));
    ($('mx-stl-guide') as HTMLButtonElement).disabled = !r.guideMesh;
    ($('mx-stl-obt') as HTMLButtonElement).disabled = !r.obturatorMesh;
    $('mx-guide-report').innerHTML =
      `<table class="tbl">${row('Superfície de osteotomia', `${fmt(r.cutCm2, 1)} cm²`)}${row('Guia (azul)', `${fmt(r.guideCm3, 1)} cm³ · ${r.screws.length} furo(s) de fixação (amarelo)`)}${row('Obturador (rosa)', `${fmt(r.obturatorMl, 1)} ml`)}</table>${ul(r.notes)}`;
    this.d.viewer.setView('anterior');
  }

  private sphere(name: string, c: Vec3, r: number, color: string) {
    this.d.viewer.setCustomMesh(name, mergeMeshes([segmentMesh([c[0], c[1], c[2] - r], [c[0], c[1], c[2] + r], [0, 0, 1], [0, 0, 1], r, 14)]), color, 0.95, true);
  }

  // ------------------------------------------------------------------ placa × implantes e guia único da fíbula
  private fibulaImplantList() {
    const plan = this.d.fibulaPlan();
    if (!plan) throw new Error('Planeie primeiro a fíbula (Reconstrução → Retalho de fíbula).');
    const R = this.d.fibula()?.radiusMm ?? 7;
    // só os implantes assentes na fíbula (a ≤ R + 3 mm de um segmento)
    const near = (p: Vec3) => {
      for (let s = 0; s + 1 < plan.joints.length; s++) {
        const a = plan.joints[s], b = plan.joints[s + 1];
        const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const L2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / L2));
        if (Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t, p[2] - a[2] - d[2] * t) <= R + 3) return true;
      }
      return false;
    };
    const implants = this.d.implants().list.filter((im) => near(im.p)).map((im) => ({ p: im.p as Vec3, axis: im.axis as Vec3, diameter: im.diameter as number, length: im.length as number }));
    return { plan, R, implants };
  }

  runPlateCheck() {
    const { plan, R, implants } = this.fibulaImplantList();
    const plate = this.d.plate();
    if (!plate) throw new Error('Faça primeiro a placa de reconstrução (Cirurgia › Mandíbula › 3 · Placa).');
    if (!implants.length) throw new Error('Coloque primeiro os implantes na fíbula («Na fíbula planeada»).');
    const r = (this.plateCheck = plateImplantCheck(plate.holes, plate.holeDirs, implants, plan.joints, R));
    this.d.viewer.clearCustom('im-scr-');
    r.screws.forEach((s, i) => {
      const L = s.status === 'ok' ? s.lengthMm : s.status === 'encurtar' ? s.lengthMm : 4;
      const b: Vec3 = [s.p[0] + s.dir[0] * L, s.p[1] + s.dir[1] * L, s.p[2] + s.dir[2] * L];
      this.d.viewer.setCustomMesh(`im-scr-${i}`, mergeMeshes([segmentMesh(s.p, b, s.dir, s.dir, 1, 10)]), s.status === 'ok' ? '#22c55e' : s.status === 'encurtar' ? '#f59e0b' : '#ef4444', 0.95, true);
    });
    $('im-fibula-report').innerHTML =
      `<table class="tbl">${row('Parafusos da placa', `${r.screws.length} · <b class="${r.conflicts ? 'warnc' : 'ok'}">${r.conflicts} em conflito</b>`)}` +
      r.perSegment.map((p) => row(`Segmento ${p.segment + 1}`, `${p.usable} parafuso(s) utilizável(is)`)).join('') +
      `</table>${ul(r.advice)}`;
  }

  exportFibulaGuide() {
    const { plan, R, implants } = this.fibulaImplantList();
    const drills = donorDrills(plan, implants);
    const g = cuttingGuide(plan, { radius: R, drills: drills.map((d) => ({ x: d.x, psiDeg: d.psiDeg })) });
    download(toSTL(g.mesh, 'SurgiPlan fibula guide with implants'), 'surgiplan-guia-fibula-implantes.stl');
    const out = g.drills.filter((d) => !d.guided).length;
    $('im-fibula-report').innerHTML =
      `<table class="tbl">${drills.map((d, i) => row(`Implante ${i + 1}`, `segmento ${d.segment + 1} · ${fmt(d.x, 1)} mm do início do guia · ${d.psiDeg}° ${g.drills[i].guided ? '(manga no guia)' : '<b class="warnc">(face medial — perfurar após a fixação)</b>'}`)).join('')}${row('Guia', `${fmt(g.lengthMm, 0)} mm · ${g.cuts.length} fendas · ${g.drills.length - out} manga(s)`)}</table>` +
      ul(['Perfuração guiada na fíbula dadora com o pedículo intacto; colocar os implantes antes ou depois de transferir, conforme o protocolo.', ...(out ? [`${out} implante(s) na face medial, fora do alcance do guia.`] : [])]);
    this.d.toast(`Guia da fíbula com ${g.drills.length - out} manga(s) de implante exportado.`, true);
  }

  // ------------------------------------------------------------------ CTV
  async runCTV() {
    const bed = this.d.bed();
    const pn: ('dta.' | 'esq.')[] = [];
    if (chk('ctv-pn-d')) pn.push('dta.');
    if (chk('ctv-pn-e')) pn.push('esq.');
    const r = await this.d.analysis.run('ctv', {
      bed: bed?.bedVoxels ?? [], highRisk: bed?.highRiskVoxels ?? [], neck: this.d.neck() ?? [], contralateral: chk('ctv-contra'),
      pn, ene: chk('ctv-ene'), margin: chk('ctv-margin'),
    });
    const { dissected, elective } = r;
    this.ctv = r.volumes;
    ($('ctv-save') as HTMLButtonElement).disabled = !r.volumes.length;
    $('ctv-report').innerHTML =
      (r.volumes.length ? `<table class="tbl">${r.volumes.map((v) => row(`<span style="color:${CTV_COLORS[v.doseGy] ?? '#999'}">■</span> ${esc(v.name)}`, `${fmt(v.ml, 1)} ml — ${esc(v.why)}`)).join('')}</table>` : '<p class="muted">Sem volumes: marque o leito e/ou proponha o esvaziamento.</p>') +
      (dissected.length ? `<p class="small muted">Níveis esvaziados: ${esc(dissected.join(', '))}${elective.length ? ` · eletivos: ${esc(elective.join(', '))}` : ''}</p>` : '') +
      ul(r.notes);
  }

  private async saveCTV() {
    if (!this.ctv?.length) return;
    for (const v of this.ctv) await this.d.addStructure(v.name, v.voxels, { color: CTV_COLORS[v.doseGy] ?? '#a3a3a3', source: 'CTV adjuvante', overwrite: true, opacity: 0.25 });
    this.d.toast(`${this.ctv.length} CTV gravados como estruturas (saem no RTSTRUCT).`, true);
  }

  // ------------------------------------------------------------------ esvaziamento real vs planeado
  async runNeckPostop() {
    const r = (this.ndpo = await this.d.analysis.run('neckPostop', { neck: this.d.neck() ?? [] }));
    ($('ndpo-reg') as HTMLButtonElement).disabled = false;
    $('ndpo-report').innerHTML =
      `<table class="tbl">${r.levels.map((l) => row(esc(l.key), `${l.planned ? 'planeado' : 'não planeado'} · gordura removida ${fmt(l.removedPct)} % → <b class="${l.agrees ? 'ok' : 'warnc'}">${esc(l.status)}</b>`)).join('')}` +
      r.structures.map((s) => row(esc(s.name), s.preserved ? `<span class="ok">preservada</span> (${fmt(s.keptPct)} %)` : `<b class="warnc">sacrificada?</b> (${fmt(s.keptPct)} %)`)).join('') +
      row('Concordância', `<b>${fmt(r.agreementPct)} %</b>`) + `</table>${ul(r.lines)}`;
  }

  private ndpoToRegistry() {
    if (!this.ndpo) return;
    const done = this.ndpo.levels.filter((l) => l.status !== 'intacto').map((l) => l.key);
    const sides = new Set(done.map((k) => (/esq\./.test(k) ? 'esq.' : /dta\./.test(k) ? 'dta.' : '')).filter(Boolean));
    this.d.prefillRegistry({ side: sides.size === 2 ? 'bilateral' : [...sides][0] ?? '', levelsDone: done.join(', ') });
    this.d.toast('Registo preenchido: acrescente os gânglios da peça por nível e guarde.', true);
  }

  // ------------------------------------------------------------------ seguimento
  private code() {
    const c = ($('fu-code') as HTMLInputElement).value.trim() || ($('out-code') as HTMLInputElement | null)?.value.trim() || '';
    if (!c) throw new Error('Indique o código do doente.');
    return c;
  }

  runSchedule() {
    try {
      const items = followUpSchedule(($('fu-date') as HTMLInputElement).value, { rt: chk('fu-rt'), smoker: chk('fu-smoker'), site: this.caseKind });
      const by = new Map<string, string[]>();
      for (const it of items) by.set(it.date, [...(by.get(it.date) ?? []), `${it.kind === 'imagem' ? '🖼 ' : it.kind === 'análise' ? '🧪 ' : ''}${it.what}`]);
      $('fu-report').innerHTML = `<table class="tbl">${[...by].map(([d, w]) => row(d, w.map(esc).join('<br>'))).join('')}</table>`;
    } catch (e) {
      $('fu-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
    }
  }

  snapshot(): ExamSnapshot {
    const inp = this.input();
    let tumorMl: number | null = null;
    if (inp?.structs) {
      const g = tumorGroups(inp.vol, inp.structs, inp.names).filter((t) => !/anterior|prévio|^CTV|leito/i.test(t.name));
      const vx = inp.vol.spacing[0] * inp.vol.spacing[1] * inp.vol.spacing[2];
      if (g.length) tumorMl = Math.round((g.reduce((a, t) => a + t.vox.length, 0) * vx) / 100) / 10;
    }
    const nodes = this.d.nodes().map((n) => ({ center: n.center, shortAxisMm: Math.round(n.shortAxisMm * 10) / 10, volumeMm3: Math.round(n.volumeMm3), level: n.level }));
    return { date: new Date().toISOString().slice(0, 10), nodes, tumorMl };
  }

  private saveExam() {
    try {
      const code = this.code();
      const s = loadFollowUp();
      const list = (s[code] ??= []);
      const snap = this.snapshot();
      const i = list.findIndex((x) => x.date === snap.date);
      if (i >= 0) list[i] = snap;
      else list.push(snap);
      list.sort((a, b) => a.date.localeCompare(b.date));
      saveFollowUp(s);
      this.d.toast(`Exame de ${snap.date} guardado (${snap.nodes.length} gânglio(s), tumor ${snap.tumorMl ?? '—'} ml).`, true);
    } catch (e) {
      this.d.toast((e as Error).message);
    }
  }

  private compare() {
    try {
      const code = this.code();
      const list = loadFollowUp()[code] ?? [];
      const cur = this.snapshot();
      const prev = [...list].reverse().find((x) => x.date < cur.date) ?? (list.length >= 2 ? list[list.length - 2] : null);
      if (!prev) throw new Error('Não há exame anterior guardado para este código.');
      const r = compareExams(prev, cur);
      $('fu-report').innerHTML = `<p><b class="${r.verdict === 'suspeita de progressão' ? 'warnc' : 'ok'}">${esc(r.verdict)}</b></p>${ul(r.lines)}`;
    } catch (e) {
      $('fu-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
    }
  }

  // ------------------------------------------------------------------ registo cifrado
  private async exportEncrypted() {
    const pass = ($('out-pass') as HTMLInputElement).value;
    try {
      const b: RegistryBundle = { version: 1, exported: new Date().toISOString(), outcomes: loadOutcomes(), followUp: loadFollowUp() };
      if (!b.outcomes.length && !Object.keys(b.followUp).length) throw new Error('Sem registos para exportar.');
      this.d.busy(true, 'A cifrar…');
      const bytes = await encryptBundle(b, pass);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
      a.download = `surgiplan-registo-${b.exported.slice(0, 10)}.spreg`;
      a.click();
      this.d.toast('Registo exportado cifrado.', true);
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
    }
  }

  async importEncrypted(f: Blob) {
    const pass = ($('out-pass') as HTMLInputElement).value;
    this.d.busy(true, 'A decifrar…');
    try {
      const other = await decryptBundle(new Uint8Array(await f.arrayBuffer()), pass);
      const mine: RegistryBundle = { version: 1, exported: '', outcomes: loadOutcomes(), followUp: loadFollowUp() };
      const m = mergeBundles(mine, other);
      saveOutcomes(m.bundle.outcomes);
      saveFollowUp(m.bundle.followUp);
      this.d.toast(`Importado: ${m.added} registo(s) e ${m.addedExams} exame(s) de seguimento novos.`, true);
      this.d.registryChanged();
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
    }
  }

  summary(): string {
    const p: string[] = [];
    if (this.salvage) p.push(`Resgate: ${this.salvage.resectable}`);
    if (this.maxillectomy) p.push(`Maxilectomia Brown ${this.maxillectomy.label} → ${this.maxillectomy.reconstruction.first}`);
    if (this.plateCheck) p.push(`Placa × implantes: ${this.plateCheck.conflicts} conflito(s)`);
    if (this.fibulaPlan) p.push(`Implantes na fíbula: ${this.fibulaPlan.implants.length}, desnível ${fmt(this.fibulaPlan.meanGapMm, 1)} mm`);
    if (this.ctv?.length) p.push('CTV: ' + this.ctv.map((v) => `${v.doseGy} Gy ${fmt(v.ml, 0)} ml`).join(', '));
    if (this.ndpo) p.push(`Esvaziamento real vs planeado: ${fmt(this.ndpo.agreementPct)} %`);
    return p.join(' · ');
  }

  reset() {
    this.salvage = this.maxillectomy = this.fibulaPlan = this.ndpo = this.plateCheck = null;
    this.mxMeshes = { guide: null, obturator: null };
    this.d.viewer.clearCustom('mx-');
    this.d.viewer.clearCustom('im-scr-');
    this.ctv = null;
    ($('mx-stl-guide') as HTMLButtonElement).disabled = ($('mx-stl-obt') as HTMLButtonElement).disabled = true;
    for (const id of ['mx-guide-report', 'sv-report', 'mx-report', 'im-fibula-report', 'ctv-report', 'ndpo-report', 'fu-report']) $(id).innerHTML = '';
    ($('ctv-save') as HTMLButtonElement).disabled = true;
    ($('ndpo-reg') as HTMLButtonElement).disabled = true;
  }
}
