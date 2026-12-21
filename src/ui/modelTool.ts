/**
 * Etapa «Modelo»: atlas anatómico do pescoço ajustado à TAC do doente (camada à parte; não altera o exame).
 */
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';
import type { Kind, LandmarkKey, ModelStructure, NeckModel, Variant } from '../core/neckAtlas';
import type { AccuracyEntry, FascialSpace, RiskRow } from '../core/neckModelPlus';
import type { Diff } from '../core/edits';
import type { MeshData } from '../core/surfaceNets';
import type { AnalysisClient } from '../worker/analysisClient';

export interface ModelDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  cursor: () => Vec3 | null;
  goTo: (p: Vec3) => void;
  addStructure: (name: string, voxels: Iterable<number>, o: { color?: string; critical?: boolean; opacity?: number; source?: string; overwrite?: boolean }) => Promise<number | null>;
  /** processo de análise em segundo plano (com alternativa no processo principal) */
  analysis?: AnalysisClient;
  /** alterações ativas do plano (ressecções, esvaziamentos) */
  activeDiffs?: () => Diff[];
  /** malha do osso (para a exportação) */
  boneMesh?: () => MeshData | null;
  toast: (m: string, ok?: boolean) => void;
  busy: (on: boolean, msg?: string) => void;
  log: (html: string) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));

const GROUPS: { key: string; name: string; kinds: Kind[] }[] = [
  { key: 'nervo', name: 'Nervos', kinds: ['nervo'] },
  { key: 'artéria', name: 'Artérias', kinds: ['artéria'] },
  { key: 'veia', name: 'Veias', kinds: ['veia'] },
  { key: 'músculo', name: 'Músculos', kinds: ['músculo'] },
  { key: 'glândula', name: 'Glândulas e paratiroides', kinds: ['glândula', 'paratiroide'] },
  { key: 'cartilagem', name: 'Cartilagens e esófago', kinds: ['cartilagem', 'víscera'] },
];
const SOURCE_TXT: Record<string, string> = { imagem: 'da imagem', relação: 'por relação', atlas: 'atlas' };

// o atlas (~35 KB) só é carregado quando a etapa «Modelo» é usada (code-splitting)
type NAMod = typeof import('../core/neckAtlas');
type NPMod = typeof import('../core/neckModelPlus');
let NA: NAMod = null as unknown as NAMod, NP: NPMod = null as unknown as NPMod;
let libsP: Promise<void> | null = null;
export const modelLibs = () =>
  (libsP ??= Promise.all([import('../core/neckAtlas'), import('../core/neckModelPlus')]).then(([a, b]) => {
    NA = a;
    NP = b;
  }));
const libsReady = () => NA !== null && NP !== null;

const ACC_KEY = 'surgiplan-model-accuracy-v1';
const LEVEL_COL: Record<string, string> = { IA: '#f4d03f', IB: '#f5b041', IIA: '#58d68d', IIB: '#45b39d', III: '#5dade2', IV: '#a569bd', VA: '#ec7063', VB: '#cd6155', VI: '#f0b27a', VII: '#aab7b8' };
const STATUS_TXT: Record<Variant['status'], string> = { detetada: '<b class="warnc">detetada</b>', 'não detetada': 'não detetada', indeterminada: '<span class="muted">indeterminada</span>', forçada: '<b class="warnc">assumida</b>', medida: 'medida', estimada: '<span class="muted">estimada</span>' };

function download(data: BlobPart, name: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export class ModelTool {
  model: NeckModel | null = null;
  risk: RiskRow[] | null = null;
  spaces: FascialSpace[] | null = null;
  levels: { key: string; vox: number[]; ml: number; mesh: MeshData | null }[] | null = null;
  levelsFromModel: string[] = [];
  calibrated: string[] = [];
  private manual: Partial<Record<LandmarkKey, Vec3>> = {};
  private shown = new Set<string>(['nervo', 'artéria', 'veia', 'glândula']);
  /** pergunta ativa do modo de estudo (o modelo fica escondido) e pontuação da sessão */
  private study: ModelStructure | null = null;
  private score = { n: 0, ok: 0, errs: [] as number[] };

  constructor(private d: ModelDeps) {
    $('md-run').onclick = () => void this.run();
    $('md-clear').onclick = () => this.clear();
    $('md-groups').innerHTML = GROUPS.map((g) => `<label class="chk"><input type="checkbox" data-g="${g.key}" ${this.shown.has(g.key) ? 'checked' : ''}/> ${g.name}</label>`).join('');
    $('md-groups').onchange = (e) => {
      const t = e.target as HTMLInputElement;
      if (t.dataset.g) t.checked ? this.shown.add(t.dataset.g) : this.shown.delete(t.dataset.g);
      this.render();
    };
    $('md-halo').onchange = () => this.render();
    $('md-only').onchange = () => this.render();
    $('md-tumor').onchange = () => this.model && void this.run();
    $('md-nonrec').onchange = () => this.model && void this.run();
    $('md-to-struct').onclick = () => void this.toStructures();
    $('md-lm').onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-lm]');
      if (!b) return;
      const key = b.dataset.lm as LandmarkKey;
      if (b.dataset.act === 'clear') delete this.manual[key];
      else {
        const c = this.d.cursor();
        if (!c) return;
        this.manual[key] = c;
      }
      void this.run();
    };
    const pick = (e: Event) => {
      const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-id]');
      if (!tr || !this.model) return;
      const st = this.model.structures.find((s) => s.id === tr.dataset.id);
      if (st?.pts?.length) {
        this.d.goTo(st.pts[Math.floor(st.pts.length / 2)]);
        this.highlight(st);
      }
    };
    $('md-table').onclick = pick;
    $('md-risk-out').onclick = pick;
    $('md-variants').onclick = (e) => {
      const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-v]');
      const v = this.model?.variants.find((x) => x.id === tr?.dataset.v);
      if (v?.pos) this.d.goTo(v.pos);
    };
    $('md-risk').onclick = () => void this.computeRisk();
    $('md-levels').onclick = () => void this.computeLevels();
    $('md-levels-struct').onclick = () => void this.levelsToStructures();
    $('md-levels-clear').onclick = () => {
      this.d.viewer.clearCustom('modelo:nivel:');
      $('md-levels-out').innerHTML = '';
    };
    $('md-spaces').onclick = () => void this.computeSpaces();
    $('md-spaces-clear').onclick = () => {
      this.d.viewer.clearCustom('modelo:espaco:');
      $('md-spaces-out').innerHTML = '';
    };
    $('md-acc-mark').onclick = () => this.markAccuracy();
    $('md-acc-csv').onclick = () => this.accuracyCsv();
    $('md-acc-clear').onclick = () => {
      if (!confirm('Apagar todos os registos de exatidão deste aparelho?')) return;
      this.saveAcc([]);
      this.renderAccuracy();
    };
    $('md-acc-cal').onchange = () => this.model && void this.run();
    $('md-study-next').onclick = () => this.studyNext();
    $('md-study-answer').onclick = () => this.studyAnswer();
    $('md-glb').onclick = () => void this.exportGlb();
    this.renderAccuracy();
  }

  summary(): string {
    if (!this.model) return '';
    const m = this.model;
    const nIn = m.structures.filter((s) => s.inTumor).map((s) => s.name);
    const vr = m.variants.filter((v) => v.status === 'detetada' || v.status === 'forçada').map((v) => v.name);
    const atRisk = (this.risk ?? []).filter((r) => r.critical && r.status !== 'afastada').map((r) => r.name);
    return `Modelo anatómico: ${m.structures.length} estruturas (${m.imageAnchors.length} âncoras da imagem${m.looMeanMm !== null ? `, erro de ancoragem ≈ ${fmt(m.looMeanMm, 1)} mm` : ''})${nIn.length ? `; no tumor: ${nIn.join(', ')}` : ''}${vr.length ? `; variantes: ${vr.join(', ')}` : ''}${atRisk.length ? `; em risco no plano: ${atRisk.join(', ')}` : ''}`;
  }

  async run() {
    const v = this.d.volume(), labels = this.d.labels();
    if (!v || !labels) {
      this.d.toast('Abra um exame primeiro.');
      return;
    }
    this.d.busy(true, 'A ajustar o modelo anatómico…');
    try {
      await modelLibs();
      const nr = ($('md-nonrec') as HTMLSelectElement).value;
      const args = { manual: this.manual, tumorDisplaces: ($('md-tumor') as HTMLSelectElement).value === 'desloca', nonRecurrentRight: nr === 'sim' ? true : nr === 'nao' ? false : ('auto' as const) };
      await new Promise((r) => setTimeout(r, 0));
      this.model = this.d.analysis
        ? await this.d.analysis.run('neckModel', args)
        : NA.buildNeckModel({ vol: v, labels, structs: this.d.structs(), names: this.d.names(), midX: this.d.midX(), hu: v.data, ...args });
      this.calibrated = ($('md-acc-cal') as HTMLInputElement).checked ? NP.applyCalibration(this.model, NP.accuracyStats(this.loadAcc())) : [];
      this.risk = this.spaces = this.levels = null;
      this.removed.clear();
      this.partial.clear();
      $('md-risk-out').innerHTML = $('md-spaces-out').innerHTML = $('md-levels-out').innerHTML = '';
      this.d.viewer.clearCustom('modelo:');
      this.render();
      this.report();
      this.fillAccSelect();
      const m = this.model;
      this.d.log(`Modelo anatómico do pescoço: ${m.landmarks.filter((l) => l.pos).length} marcos, ${m.imageAnchors.length} estruturas da imagem como âncoras${m.looMeanMm !== null ? `, erro de ancoragem ≈ ${fmt(m.looMeanMm, 1)} mm` : ''}.`);
      if ((this.d.activeDiffs?.() ?? []).length) this.planChanged();
    } catch (e) {
      $('md-summary').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
      this.renderLandmarks();
    } finally {
      this.d.busy(false);
    }
  }

  clear() {
    this.model = null;
    this.risk = this.spaces = this.levels = null;
    this.removed.clear();
    this.partial.clear();
    this.study = null;
    this.onRisk?.();
    this.d.viewer.clearCustom('modelo:');
    if (($('md-only') as HTMLInputElement).checked) {
      ($('md-only') as HTMLInputElement).checked = false;
      this.d.viewer.isolateCustom(null);
    }
    for (const id of ['md-summary', 'md-table', 'md-lm', 'md-risk-out', 'md-levels-out', 'md-spaces-out', 'md-study-out']) $(id).innerHTML = '';
    $('md-variants').innerHTML = '<span class="muted">Gere o modelo.</span>';
  }

  /** Estruturas visíveis no 3D (para testes). */
  visibleCount(): number {
    return this.model ? this.model.structures.filter((s) => this.isShown(s)).length : 0;
  }

  private isShown(s: ModelStructure) {
    const g = GROUPS.find((x) => x.kinds.includes(s.kind));
    if (!g || !this.shown.has(g.key)) return false;
    // da imagem: já está no exame; no modo «só o modelo» desenha-se também
    return s.source !== 'imagem' || ($('md-only') as HTMLInputElement).checked;
  }

  /** Malha de uma estrutura do modelo (a mesma que se desenha). */
  private meshOf(s: ModelStructure): MeshData | null {
    if (s.mesh) return s.mesh;
    if (s.pts && s.pts.length >= 2) return NA.tubeMesh(s.pts, s.r!);
    if (s.pts?.length) {
      const r = s.r?.[0] ?? 4;
      return NA.ellipsoidMesh(s.pts[0], [r, r, r]);
    }
    return null;
  }

  private render() {
    const V = this.d.viewer;
    for (const k of ['modelo:sel']) V.setCustomMesh(k, null);
    // só as estruturas (níveis e espaços mantêm-se)
    V.clearCustom('modelo:s:');
    V.clearCustom('modelo:halo:');
    if (!this.model || this.study) return this.isolate();
    const halo = ($('md-halo') as HTMLInputElement).checked;
    for (const s of this.model.structures) {
      if (!this.isShown(s) || this.removed.has(s.id)) continue;
      const op = (s.source === 'atlas' ? 0.8 : !s.mesh && s.pts?.length === 1 && s.source !== 'imagem' ? 0.6 : 1) * (this.partial.has(s.id) ? 0.45 : 1);
      V.setCustomMesh(`modelo:s:${s.id}`, this.meshOf(s), s.color, op);
      if (halo && s.source !== 'imagem') {
        if (s.pts && s.pts.length >= 2 && !s.mesh) V.setCustomMesh(`modelo:halo:${s.id}`, NA.tubeMesh(s.pts, s.pts.map((_, i) => (s.r?.[i] ?? 1) + (s.sigma[i] ?? s.sigmaMm))), s.color, 0.12);
        else if (s.kind === 'paratiroide' && s.pts?.length) V.setCustomMesh(`modelo:halo:${s.id}`, NA.ellipsoidMesh(s.pts[0], [s.sigmaMm, s.sigmaMm, s.sigmaMm]), s.color, 0.12);
      }
    }
    this.isolate();
  }

  private isolate() {
    this.d.viewer.isolateCustom(($('md-only') as HTMLInputElement).checked ? 'modelo:' : null);
  }

  private highlight(s: ModelStructure) {
    if (!s.pts) return;
    const V = this.d.viewer;
    V.setCustomMesh('modelo:sel', null);
    if (s.pts.length >= 2) V.setCustomMesh('modelo:sel', NA.tubeMesh(s.pts, s.pts.map((_, i) => (s.r?.[i] ?? 1) + 0.8)), '#ffffff', 0.9, true);
    else V.setCustomMesh('modelo:sel', NA.ellipsoidMesh(s.pts[0], [5, 5, 5]), '#ffffff', 0.9, true);
  }

  private renderLandmarks() {
    if (!libsReady()) return void modelLibs().then(() => this.renderLandmarks());
    const m = this.model;
    const LM = NA.LANDMARKS;
    const rows = LM.map((l) => {
      const r = m?.landmarks.find((x) => x.key === l.key);
      const src = r ? (r.source === 'manual' ? '<b>à mão</b>' : r.source === 'auto' ? esc(r.how ?? 'auto') : '<span class="warnc">em falta</span>') : this.manual[l.key] ? '<b>à mão</b>' : '—';
      const loo = r?.looMm !== undefined ? `${fmt(r.looMm, 1)} mm` : '';
      const btn = l.manual ? `<button class="btn sm" data-lm="${l.key}" title="Usar a posição do cursor das vistas 2D">usar cursor</button>${this.manual[l.key] ? ` <button class="btn sm" data-lm="${l.key}" data-act="clear">auto</button>` : ''}` : '';
      return `<tr><td>${esc(l.name)}</td><td>${src}</td><td>${loo}</td><td>${btn}</td></tr>`;
    });
    $('md-lm').innerHTML = `<p class="small muted">Para corrigir um marco: clique no ponto certo nas vistas 2D (axial/coronal/sagital) e prima «usar cursor». Sem IA, o mento, os gónios e o hioide são procurados no osso. A última coluna é o erro de previsão desse marco a partir dos outros (validação cruzada).</p><table class="tbl small"><tr><th>Marco</th><th>Origem</th><th>Erro</th><th></th></tr>${rows.join('')}</table>`;
  }

  private renderVariants() {
    const m = this.model!;
    $('md-variants').innerHTML = `<table class="tbl small"><tr><th>Variante</th><th>Estado</th><th>Achado</th></tr>${m.variants
      .map((v) => `<tr data-v="${v.id}"${v.pos ? ' style="cursor:pointer"' : ''}><td>${esc(v.name)}</td><td>${STATUS_TXT[v.status]}</td><td>${esc(v.detail)}${v.implication ? `<br><span class="muted">${esc(v.implication)}</span>` : ''}</td></tr>`)
      .join('')}</table>`;
  }

  private report() {
    const m = this.model!;
    const S = m.structures;
    const n = (src: string) => S.filter((s) => s.source === src).length;
    const near = S.filter((s) => s.critical && s.tumorMinMm !== null && s.tumorMinMm < 5).sort((a, b) => (a.tumorMinMm ?? 0) - (b.tumorMinMm ?? 0));
    const vAlert = m.variants.filter((v) => v.status === 'detetada' || v.status === 'forçada');
    $('md-summary').innerHTML =
      `<table class="tbl small">` +
      `<tr><td>Estruturas</td><td>${S.length}: ${n('imagem')} da imagem · ${n('relação')} por relação com a imagem · ${n('atlas')} só do atlas</td></tr>` +
      `<tr><td>Âncoras</td><td>${m.landmarks.filter((l) => l.pos).length} marcos${m.imageAnchors.length ? ` + ${esc(m.imageAnchors.join(', '))}` : ''}</td></tr>` +
      `<tr><td>Erro de ancoragem</td><td>${m.looMeanMm !== null ? `${fmt(m.looMeanMm, 1)} mm médio, ${fmt(m.looMaxMm, 1)} mm máx. (validação cruzada nos marcos)` : '—'}</td></tr>` +
      (this.calibrated.length ? `<tr><td>Calibração local</td><td>incerteza ajustada em ${this.calibrated.length} estrutura(s) pelo registo de exatidão</td></tr>` : '') +
      `</table>` +
      (vAlert.length ? `<div class="alert warn small"><b>Variante:</b> ${vAlert.map((v) => `${esc(v.name)} — ${esc(v.implication ?? v.detail)}`).join('; ')}</div>` : '') +
      (near.length ? `<div class="alert warn small"><b>Junto do tumor (&lt; 5 mm):</b> ${near.map((s) => `${esc(s.name)} ${s.inTumor ? '(atravessa — ' + (s.displaced ? 'deslocado no modelo' : 'possível invasão') + ')' : fmt(s.tumorMinMm, 1) + ' mm'}`).join('; ')}</div>` : '') +
      (m.warnings.length ? `<ul class="small">${m.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '') +
      `<p class="small muted">Estruturas «por relação» e «atlas» são <b>inferidas</b> (não visíveis na TAC): a auréola mostra a incerteza. Confirmar sempre clinicamente (neuromonitorização, Doppler, identificação cirúrgica).</p>`;
    const order: Record<string, number> = { nervo: 0, paratiroide: 1, artéria: 2, veia: 3, glândula: 4, músculo: 5, cartilagem: 6, víscera: 7 };
    const rows = [...S].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name)).map((s) => {
      const flags = [this.removed.has(s.id) ? '<b class="warnc">ressecada no plano</b>' : this.partial.has(s.id) ? '<span class="warnc">parcialmente no campo</span>' : '', s.inTumor ? `<span class="warnc">${s.displaced ? 'deslocado pelo tumor' : 'no tumor'}</span>` : '', s.conflicts ? `${s.conflicts} pt. ajustados à imagem` : '', s.note ? `<span class="muted" title="${esc(s.note)}">ⓘ</span>` : ''].filter(Boolean).join(' ');
      const src = s.source === 'imagem' ? `<span title="${esc(s.imageName ?? '')}">${SOURCE_TXT[s.source]}</span>` : SOURCE_TXT[s.source];
      return `<tr data-id="${s.id}" style="cursor:pointer"><td><i class="sw" style="background:${s.color}"></i> ${esc(s.name)}${s.critical ? ' <b class="warnc" title="estrutura crítica">!</b>' : ''}</td><td>${src}</td><td>±${fmt(s.sigmaMm, 0)} mm</td><td>${s.tumorMinMm !== null ? fmt(s.tumorMinMm, 0) + ' mm' : '—'}</td><td>${flags}</td></tr>`;
    });
    $('md-table').innerHTML = `<table class="tbl small"><tr><th>Estrutura</th><th>Origem</th><th>Incerteza</th><th>Tumor</th><th></th></tr>${rows.join('')}</table>`;
    this.renderLandmarks();
    this.renderVariants();
  }

  private need(): NeckModel | null {
    if (!this.model) this.d.toast('Gere primeiro o modelo.');
    return this.model;
  }

  /** modelo sem as partes que não interessam ao processo em segundo plano */
  private lite() {
    const m = this.model!;
    return { structures: m.structures, landmarks: m.landmarks };
  }

  // ------------------------------------------------------------ estruturas em risco
  /**
   * Chamado depois de cada operação do plano (e ao desfazer/refazer): com «Seguir o plano» ligado, o risco é
   * recalculado em segundo plano e as estruturas ressecadas saem do modelo, sem premir «Calcular».
   */
  planChanged() {
    if (!this.model || !($('md-follow') as HTMLInputElement | null)?.checked) return;
    clearTimeout(this.followT);
    this.followT = setTimeout(() => void this.computeRisk(true), 400);
  }
  private followT: ReturnType<typeof setTimeout> | undefined;
  private riskSeq = 0;
  /** estruturas ressecadas no plano (≥ 95 % dentro do campo) e parcialmente ressecadas (≥ 30 %) */
  removed = new Set<string>();
  partial = new Set<string>();

  async computeRisk(quiet = false) {
    if (quiet ? !this.model : !this.need()) return;
    const diffs = this.d.activeDiffs?.() ?? [];
    const seq = ++this.riskSeq;
    if (!diffs.length) {
      const had = this.risk !== null || this.removed.size > 0;
      this.risk = null;
      this.removed.clear();
      this.partial.clear();
      $('md-risk-out').innerHTML = '<p class="small muted">Ainda não há ressecções nem esvaziamentos simulados no plano (Cirurgia / Oncologia).</p>';
      if (had) this.render();
      this.onRisk?.();
      return;
    }
    const margin = Number(($('md-risk-margin') as HTMLInputElement).value) || 5;
    if (!quiet) this.d.busy(true, 'A cruzar o plano com o modelo…');
    try {
      const risk = this.d.analysis
        ? await this.d.analysis.run('modelRisk', { model: this.lite(), diffs, marginMm: margin })
        : NP.structuresAtRisk(this.model!, this.d.volume()!, NP.removedMask(this.d.labels()!.length, diffs), margin);
      if (seq !== this.riskSeq || !this.model) return; // chegou um pedido mais recente
      this.risk = risk;
      const before = [...this.removed].join();
      // as glândulas da imagem são desenhadas como elipsoides ajustados à segmentação (forma aproximada):
      // basta metade do elipsoide no campo; as do modelo (tubos/pontos) precisam de ≥ 95 %
      const full = (r: RiskRow) => r.removedFrac >= (r.source === 'imagem' ? 0.5 : 0.95);
      this.removed = new Set(risk.filter(full).map((r) => r.id));
      this.partial = new Set(risk.filter((r) => !full(r) && r.removedFrac >= 0.3).map((r) => r.id));
      this.renderRisk(margin);
      this.render();
      const crit = risk.filter((r) => r.critical && r.status !== 'afastada');
      const removedNow = [...this.removed].filter((id) => !before.split(',').includes(id));
      if (!quiet) this.d.log(`Estruturas em risco no plano (modelo): ${crit.length ? crit.map((r) => `${esc(r.name)} (${r.status}, P≈${fmt(100 * r.pInField, 0)} %)`).join(', ') : 'nenhuma estrutura crítica no campo nem a menos de ' + margin + ' mm'}.`);
      else if (removedNow.length || crit.some((r) => r.status === 'no campo')) {
        const names = removedNow.map((id) => risk.find((r) => r.id === id)!.name);
        const inField = crit.filter((r) => r.status === 'no campo' && !this.removed.has(r.id)).map((r) => r.name);
        this.d.log(`Modelo atualizado com o plano: ${names.length ? `ressecadas ${names.map(esc).join(', ')}` : ''}${names.length && inField.length ? '; ' : ''}${inField.length ? `no campo ${inField.map(esc).join(', ')}` : ''}.`);
      }
      this.onRisk?.();
    } catch (e) {
      if (!quiet) this.d.toast((e as Error).message);
    } finally {
      if (!quiet) this.d.busy(false);
    }
  }
  /** avisado quando o risco muda (modo bloco) */
  onRisk?: () => void;

  private stepCache = new WeakMap<object, { margin: number; rows: RiskRow[] }>();
  /**
   * Modo bloco: estruturas do modelo em risco NESTE passo (só a operação do passo, não o plano acumulado),
   * com a distância e a incerteza. Destaca no 3D a estrutura crítica mais próxima. '' sem modelo.
   */
  async stepRiskHtml(diff: Diff | null): Promise<string> {
    if (!this.model || !diff) {
      if (this.model) this.d.viewer.setCustomMesh('modelo:sel', null);
      return '';
    }
    const margin = Number(($('md-risk-margin') as HTMLInputElement | null)?.value) || 5;
    let c = this.stepCache.get(diff);
    if (!c || c.margin !== margin) {
      const rows = this.d.analysis
        ? await this.d.analysis.run('modelRisk', { model: this.lite(), diffs: [diff], marginMm: margin })
        : NP.structuresAtRisk(this.model, this.d.volume()!, NP.removedMask(this.d.labels()!.length, [diff]), margin);
      this.stepCache.set(diff, (c = { margin, rows }));
    }
    // críticas primeiro (nervos e vasos que não se podem lesar), depois pela distância
    const show = c.rows.filter((r) => r.status !== 'afastada' || (r.critical && r.pInField >= 0.05)).sort((a, b) => Number(b.critical) - Number(a.critical) || a.signedMm - b.signedMm);
    const top = show.find((r) => r.critical);
    const st = top && this.model.structures.find((s) => s.id === top.id);
    if (st) this.highlight(st);
    else this.d.viewer.setCustomMesh('modelo:sel', null);
    if (!show.length) return `<div class="or-risk ok">Modelo: nenhuma estrutura a menos de ${margin} mm neste passo.</div>`;
    const rel = (r: RiskRow) => (r.status === 'no campo' ? (r.removedFrac >= (r.source === 'imagem' ? 0.5 : 0.95) ? 'ressecada' : 'no campo') : `a ${fmt(Math.max(0, r.signedMm), 1)} mm`);
    return `<div class="or-risk"><b>Em risco neste passo (modelo):</b><ul>${show
      .slice(0, 8)
      .map((r) => `<li${r.critical ? ' class="crit"' : ''}>${r.critical ? '⚠ ' : ''}${esc(r.name)} — ${rel(r)} (±${fmt(r.sigmaMm, 0)} mm, P ${fmt(100 * r.pInField, 0)} %)</li>`)
      .join('')}</ul></div>`;
  }

  private renderRisk(margin: number) {
    const R = this.risk ?? [];
    const show = R.filter((r) => r.status !== 'afastada' || r.pInField >= 0.05);
    if (!show.length) {
      $('md-risk-out').innerHTML = `<p class="small ok">Nenhuma estrutura do modelo no campo nem a menos de ${margin} mm.</p>`;
      return;
    }
    const st = (r: RiskRow) => (r.status === 'no campo' ? '<b class="warnc">no campo</b>' : r.status === 'junto' ? `<span class="warnc">a ${fmt(r.signedMm, 1)} mm</span>` : `${fmt(r.signedMm, 0)} mm`);
    $('md-risk-out').innerHTML =
      `<table class="tbl small"><tr><th>Estrutura</th><th>Relação</th><th>P(no campo)</th><th>Incerteza</th><th>Origem</th></tr>${show
        .map((r) => `<tr data-id="${r.id}" style="cursor:pointer"><td>${esc(r.name)}${r.critical ? ' <b class="warnc">!</b>' : ''}</td><td>${st(r)}${r.insideFrac > 0 ? ` (${fmt(100 * r.insideFrac, 0)} % dentro)` : ''}</td><td>${fmt(100 * r.pInField, 0)} %</td><td>±${fmt(r.sigmaMm, 0)} mm</td><td>${SOURCE_TXT[r.source]}</td></tr>`)
        .join('')}</table>` +
      `<p class="small muted">P(no campo) ≈ Φ(−d/σ): probabilidade de a estrutura real estar dentro do campo, dada a distância d e a incerteza σ do modelo. Para o consentimento: nomear as estruturas críticas com P ≥ 5 %.</p>`;
  }

  // ------------------------------------------------------------ níveis
  async computeLevels() {
    if (!this.need()) return;
    this.d.busy(true, 'A mapear os níveis ganglionares…');
    try {
      let r: { levels: { key: string; vox: number[]; ml: number; mesh: MeshData | null }[]; fromModel: string[] };
      if (this.d.analysis) r = await this.d.analysis.run('modelLevels', { model: this.lite() });
      else throw new Error('Sem processo de análise.');
      this.levels = r.levels;
      this.levelsFromModel = r.fromModel;
      const V = this.d.viewer;
      V.clearCustom('modelo:nivel:');
      for (const l of r.levels) V.setCustomMesh(`modelo:nivel:${l.key}`, l.mesh, LEVEL_COL[l.key.split(' ')[0]] ?? '#aab7b8', 0.35);
      this.isolate();
      const rows = [...r.levels].sort((a, b) => a.key.localeCompare(b.key)).map((l) => `<tr><td><i class="sw" style="background:${LEVEL_COL[l.key.split(' ')[0]] ?? '#aab7b8'}"></i> ${esc(l.key)}</td><td>${fmt(l.ml, 1)} ml</td></tr>`);
      $('md-levels-out').innerHTML = `<table class="tbl small"><tr><th>Nível</th><th>Volume</th></tr>${rows.join('')}</table>${r.fromModel.length ? `<p class="small muted">Limites vindos do modelo (não segmentados): ${esc(r.fromModel.join(', '))}.</p>` : ''}<p class="small muted">Nível VII (mediastino superior) fica abaixo do manúbrio e só aparece se o exame o incluir com as estruturas mediastínicas segmentadas.</p>`;
      this.d.log(`Níveis ganglionares a partir do modelo: ${r.levels.length} regiões${r.fromModel.length ? ` (limites do modelo: ${esc(r.fromModel.join(', '))})` : ''}.`);
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
    }
  }

  async levelsToStructures() {
    if (!this.levels) await this.computeLevels();
    if (!this.levels) return;
    this.d.busy(true, 'A criar os níveis…');
    let n = 0;
    try {
      for (const l of this.levels) if (await this.d.addStructure(`Nível ${l.key} (modelo)`, l.vox, { color: LEVEL_COL[l.key.split(' ')[0]] ?? '#aab7b8', opacity: 0.35, source: 'níveis', overwrite: true })) n++;
    } finally {
      this.d.busy(false);
    }
    this.d.toast(`${n} nível(eis) criado(s) como estruturas (entram no esvaziamento e na RT).`, true);
  }

  // ------------------------------------------------------------ espaços fasciais
  async computeSpaces() {
    if (!this.need()) return;
    this.d.busy(true, 'A construir os espaços fasciais…');
    try {
      const sp = this.d.analysis
        ? await this.d.analysis.run('modelSpaces', { model: this.lite() })
        : NP.fascialSpaces(this.model!, this.d.volume()!, this.d.labels()!, this.d.structs(), this.d.names(), this.d.midX());
      this.spaces = sp;
      const V = this.d.viewer;
      V.clearCustom('modelo:espaco:');
      for (const s of sp) V.setCustomMesh(`modelo:espaco:${s.id}`, s.mesh, s.color, 0.22);
      this.isolate();
      const anyT = sp.some((s) => s.tumorMl > 0);
      $('md-spaces-out').innerHTML =
        `<table class="tbl small"><tr><th>Espaço</th><th>Volume</th><th>Tumor</th></tr>${sp
          .map((s) => `<tr><td><i class="sw" style="background:${s.color}"></i> ${esc(s.name)}</td><td>${fmt(s.volumeMl, 0)} ml</td><td>${s.tumorMl > 0 ? `<b class="${s.tumorFrac > 0.05 ? 'warnc' : ''}">${fmt(s.tumorMl, 1)} ml (${fmt(100 * s.tumorFrac, 0)} %)</b>` : '—'}</td></tr>`)
          .join('')}</table>` +
        (anyT ? '' : '<p class="small muted">Sem tumor segmentado (estrutura com «tumor» no nome).</p>') +
        '<p class="small muted">Aproximação geométrica a partir do modelo (não segue as fáscias reais): serve para orientar a via de extensão e o estadiamento, não para o substituir.</p>';
      const inv = sp.filter((s) => s.tumorFrac > 0.05);
      if (inv.length) this.d.log(`Espaços fasciais com tumor (modelo): ${inv.map((s) => `${esc(s.name)} ${fmt(100 * s.tumorFrac, 0)} %`).join(', ')}.`);
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
    }
  }

  // ------------------------------------------------------------ registo de exatidão
  private loadAcc(): AccuracyEntry[] {
    try {
      return JSON.parse(localStorage.getItem(ACC_KEY) ?? '[]') as AccuracyEntry[];
    } catch {
      return [];
    }
  }

  private saveAcc(a: AccuracyEntry[]) {
    try {
      localStorage.setItem(ACC_KEY, JSON.stringify(a));
    } catch {
      /* sem armazenamento */
    }
  }

  private fillAccSelect() {
    const S = (this.model?.structures ?? []).filter((s) => s.source !== 'imagem' && s.pts?.length);
    $('md-acc-struct').innerHTML = S.sort((a, b) => a.name.localeCompare(b.name)).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  }

  private markAccuracy() {
    if (!this.need()) return;
    const c = this.d.cursor();
    const st = this.model!.structures.find((s) => s.id === ($('md-acc-struct') as HTMLSelectElement).value);
    if (!c || !st) {
      this.d.toast('Escolha a estrutura e ponha o cursor 2D na posição real.');
      return;
    }
    const err = NP.distanceToStructure(st, c);
    const all = this.loadAcc();
    all.push({ t: Date.now(), id: st.id, name: st.name, kind: st.kind, source: st.source, errMm: Math.round(err * 10) / 10, sigmaMm: Math.round(st.sigmaMm * 10) / 10 });
    this.saveAcc(all);
    this.renderAccuracy();
    this.d.toast(`${st.name}: erro do modelo ${fmt(err, 1)} mm (incerteza prevista ±${fmt(st.sigmaMm, 0)} mm).`, err <= 2 * st.sigmaMm);
    this.d.log(`Exatidão do modelo: ${esc(st.name)} a ${fmt(err, 1)} mm da posição real (±${fmt(st.sigmaMm, 0)} mm previsto).`);
  }

  private renderAccuracy() {
    if (!libsReady()) return void modelLibs().then(() => this.renderAccuracy());
    const all = this.loadAcc();
    if (!all.length) {
      $('md-acc-out').innerHTML = '<p class="small muted">Sem registos neste aparelho.</p>';
      return;
    }
    const st = NP.accuracyStats(all);
    $('md-acc-out').innerHTML = `<table class="tbl small"><tr><th>Estrutura</th><th>n</th><th>Erro médio</th><th>Mediana</th><th>Máx.</th><th>≤ 2σ</th><th>Fator σ</th></tr>${st
      .map((s) => `<tr${s.base === '*' ? ' style="font-weight:600"' : ''}><td>${esc(s.name)}</td><td>${s.n}</td><td>${fmt(s.meanMm, 1)} mm</td><td>${fmt(s.medianMm, 1)} mm</td><td>${fmt(s.maxMm, 1)} mm</td><td>${fmt(100 * s.within2s, 0)} %</td><td>${s.n >= 3 ? fmt(s.scale, 2) : '—'}</td></tr>`)
      .join('')}</table><p class="small muted">≤ 2σ deveria rondar 95 %. Fator σ &gt; 1: o modelo é otimista (incerteza real maior); &lt; 1: pessimista.</p>`;
  }

  private accuracyCsv() {
    const all = this.loadAcc();
    const csv = ['data,estrutura,id,tipo,origem,erro_mm,sigma_mm', ...all.map((e) => [new Date(e.t).toISOString(), `"${e.name}"`, e.id, e.kind, e.source, e.errMm, e.sigmaMm].join(','))].join('\n');
    download(csv, 'surgiplan-exatidao-modelo.csv', 'text/csv');
  }

  // ------------------------------------------------------------ modo de estudo
  private studyNext() {
    if (!this.need()) return;
    const pool = this.model!.structures.filter((s) => s.source !== 'imagem' && s.pts?.length && (s.kind === 'nervo' || s.kind === 'paratiroide' || s.critical));
    if (!pool.length) return;
    const st = pool[Math.floor(Math.random() * pool.length)];
    this.study = st;
    this.render();
    this.d.viewer.setCustomMesh('modelo:sel', null);
    $('md-study-out').innerHTML = `<p><b>Onde está: ${esc(st.name)}?</b></p><p class="small muted">Clique na posição numa vista 2D e prima «Responder». (O modelo está escondido até responder.)</p>`;
  }

  private studyAnswer() {
    const st = this.study;
    const c = this.d.cursor();
    if (!st || !c) {
      this.d.toast(st ? 'Clique primeiro numa vista 2D.' : 'Peça uma pergunta.');
      return;
    }
    const err = NP.distanceToStructure(st, c);
    const tol = st.sigmaMm + 5;
    const ok = err <= tol;
    const q = this.score;
    q.n++;
    if (ok) q.ok++;
    q.errs.push(err);
    this.study = null;
    this.render();
    this.highlight(st);
    if (st.pts?.length) this.d.goTo(st.pts[Math.floor(st.pts.length / 2)]);
    const mean = q.errs.reduce((a, b) => a + b, 0) / q.errs.length;
    $('md-study-out').innerHTML = `<p class="${ok ? 'ok' : 'warnc'}"><b>${ok ? 'Certo' : 'Longe'}</b>: ${fmt(err, 1)} mm de ${esc(st.name)} (tolerância ${fmt(tol, 0)} mm = incerteza do modelo + 5 mm).</p>${st.note ? `<p class="small muted">${esc(st.note)}</p>` : ''}<p class="small">Pontuação: ${q.ok}/${q.n} · erro médio ${fmt(mean, 1)} mm</p>`;
  }

  // ------------------------------------------------------------ exportação glb
  async exportGlb() {
    if (!this.need()) return;
    const THREE = await import('three');
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
    const root = new THREE.Group();
    root.name = 'SurgiPlan modelo do pescoço';
    // LPS (mm) → glTF (m, Y para cima): X = esquerda, Y = cranial, Z = anterior
    root.rotation.x = -Math.PI / 2;
    root.scale.setScalar(0.001);
    const add = (name: string, m: MeshData | null, color: string, opacity = 1) => {
      if (!m || !m.indices.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
      g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, transparent: opacity < 1, opacity });
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = name;
      root.add(mesh);
    };
    for (const s of this.model!.structures) if (this.isShown(s) || (s.source === 'imagem' && GROUPS.some((g) => g.kinds.includes(s.kind) && this.shown.has(g.key)))) add(s.name, this.meshOf(s), s.color);
    for (const l of this.levels ?? []) add(`Nível ${l.key}`, l.mesh, LEVEL_COL[l.key.split(' ')[0]] ?? '#aab7b8', 0.35);
    for (const s of this.spaces ?? []) add(s.name, s.mesh, s.color, 0.25);
    if (($('md-glb-bone') as HTMLInputElement).checked) add('Osso', this.d.boneMesh?.() ?? null, '#e8e2d0');
    // centra na origem (o hioide do doente)
    const hy = this.model!.landmarks.find((l) => l.key === 'Hy')?.pos;
    if (hy) for (const c of root.children) c.position.set(-hy[0], -hy[1], -hy[2]);
    const scene = new THREE.Scene();
    scene.add(root);
    const out = (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
    download(out, 'surgiplan-modelo-pescoco.glb', 'model/gltf-binary');
    this.d.toast(`Modelo exportado (${root.children.length} peças, ${fmt(out.byteLength / 1e6, 1)} MB).`, true);
  }

  // ------------------------------------------------------------ relatório
  /** Secção «Modelo anatómico» do relatório do plano (HTML). */
  reportHtml(): string {
    const m = this.model;
    if (!m) return '';
    const S = m.structures;
    const crit = S.filter((s) => s.critical && s.source !== 'imagem').sort((a, b) => a.name.localeCompare(b.name));
    const parts: string[] = [];
    parts.push(`<table><tr><td>Estruturas</td><td>${S.length} (${S.filter((s) => s.source === 'imagem').length} da imagem, ${S.filter((s) => s.source === 'relação').length} por relação, ${S.filter((s) => s.source === 'atlas').length} do atlas)</td></tr><tr><td>Marcos</td><td>${m.landmarks.filter((l) => l.pos).length} de ${m.landmarks.length}${m.looMeanMm !== null ? `; erro de ancoragem ${fmt(m.looMeanMm, 1)} mm (máx. ${fmt(m.looMaxMm, 1)})` : ''}</td></tr>${this.calibrated.length ? `<tr><td>Calibração local</td><td>${this.calibrated.length} estrutura(s)</td></tr>` : ''}</table>`);
    parts.push(`<p><b>Variantes</b></p><table>${m.variants.map((v) => `<tr><td>${esc(v.name)}</td><td>${STATUS_TXT[v.status]}</td><td>${esc(v.detail)}${v.implication && (v.status === 'detetada' || v.status === 'forçada' || v.id.startsWith('bif')) ? ` <span class="muted">${esc(v.implication)}</span>` : ''}</td></tr>`).join('')}</table>`);
    if (this.risk?.length) {
      const R = this.risk.filter((r) => r.status !== 'afastada' || r.pInField >= 0.05);
      parts.push(`<p><b>Estruturas em risco no plano</b></p><table><tr><th>Estrutura</th><th>Relação</th><th>P(no campo)</th><th>Incerteza</th></tr>${R.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.status === 'no campo' ? 'no campo' : `${fmt(r.signedMm, 1)} mm`}</td><td>${fmt(100 * r.pInField, 0)} %</td><td>±${fmt(r.sigmaMm, 0)} mm</td></tr>`).join('')}</table>`);
    }
    const tum = crit.filter((s) => s.tumorMinMm !== null && s.tumorMinMm < 10);
    if (tum.length) parts.push(`<p><b>Junto do tumor</b>: ${tum.map((s) => `${esc(s.name)} ${s.inTumor ? '(atravessa)' : fmt(s.tumorMinMm, 0) + ' mm'}`).join('; ')}</p>`);
    if (this.spaces?.some((s) => s.tumorMl > 0)) parts.push(`<p><b>Espaços fasciais com tumor</b>: ${this.spaces.filter((s) => s.tumorMl > 0).map((s) => `${esc(s.name)} ${fmt(s.tumorMl, 1)} ml (${fmt(100 * s.tumorFrac, 0)} %)`).join('; ')}</p>`);
    if (this.levels) parts.push(`<p><b>Níveis ganglionares</b>: ${this.levels.map((l) => `${esc(l.key)} ${fmt(l.ml, 0)} ml`).join(' · ')}${this.levelsFromModel.length ? ` <span class="muted">(limites do modelo: ${esc(this.levelsFromModel.join(', '))})</span>` : ''}</p>`);
    parts.push(`<p><b>Estruturas críticas inferidas</b></p><table><tr><th>Estrutura</th><th>Origem</th><th>Incerteza</th></tr>${crit.map((s) => `<tr><td>${esc(s.name)}</td><td>${SOURCE_TXT[s.source]}</td><td>±${fmt(s.sigmaMm, 0)} mm</td></tr>`).join('')}</table>`);
    parts.push('<p class="muted">Posições de nervos, paratiroides e vasos não segmentados inferidas por um atlas ajustado à TAC: confirmar sempre intraoperatoriamente (neuromonitorização, identificação visual).</p>');
    return parts.join('');
  }

  /** Converte as estruturas inferidas críticas visíveis em estruturas do plano (alertas, exportação DICOM). */
  async toStructures() {
    const v = this.d.volume();
    if (!this.model || !v) return;
    const pick = this.model.structures.filter((s) => s.source !== 'imagem' && s.critical && this.isShown(s));
    if (!pick.length) {
      this.d.toast('Nenhuma estrutura crítica inferida visível.');
      return;
    }
    this.d.busy(true, 'A criar estruturas…');
    let n = 0;
    try {
      for (const s of pick) {
        const vox = NA.modelStructureVoxels(v, s);
        if (!vox.length) continue;
        const id = await this.d.addStructure(`${s.name} (modelo)`, vox, { color: s.color, critical: true, source: 'modelo', overwrite: true });
        if (id) n++;
      }
    } finally {
      this.d.busy(false);
    }
    this.d.toast(`${n} estrutura(s) do modelo acrescentada(s) ao plano (entram nos alertas de estruturas críticas).`, true);
    this.d.log(`Modelo anatómico: ${n} estrutura(s) inferida(s) convertida(s) em estruturas do plano.`);
  }
}
