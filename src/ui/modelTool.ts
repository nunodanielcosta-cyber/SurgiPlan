/**
 * Etapa «Modelo»: atlas anatómico do pescoço ajustado à TAC do doente (camada à parte; não altera o exame).
 */
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';
import type { Kind, LandmarkKey, ModelStructure, NeckModel } from '../core/neckAtlas';

export interface ModelDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  cursor: () => Vec3 | null;
  goTo: (p: Vec3) => void;
  addStructure: (name: string, voxels: Iterable<number>, o: { color?: string; critical?: boolean; source?: string; overwrite?: boolean }) => Promise<number | null>;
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

export class ModelTool {
  model: NeckModel | null = null;
  private manual: Partial<Record<LandmarkKey, Vec3>> = {};
  private shown = new Set<string>(['nervo', 'artéria', 'veia', 'glândula']);
  private mod: typeof import('../core/neckAtlas') | null = null;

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
    $('md-table').onclick = (e) => {
      const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-id]');
      if (!tr || !this.model) return;
      const st = this.model.structures.find((s) => s.id === tr.dataset.id);
      if (st?.pts?.length) {
        this.d.goTo(st.pts[Math.floor(st.pts.length / 2)]);
        this.highlight(st);
      }
    };
  }

  summary(): string {
    if (!this.model) return '';
    const m = this.model;
    const nIn = m.structures.filter((s) => s.inTumor).map((s) => s.name);
    return `Modelo anatómico: ${m.structures.length} estruturas (${m.imageAnchors.length} âncoras da imagem${m.looMeanMm !== null ? `, erro de ancoragem ≈ ${fmt(m.looMeanMm, 1)} mm` : ''})${nIn.length ? `; no tumor: ${nIn.join(', ')}` : ''}`;
  }

  async run() {
    const v = this.d.volume(), labels = this.d.labels();
    if (!v || !labels) {
      this.d.toast('Abra um exame primeiro.');
      return;
    }
    this.d.busy(true, 'A ajustar o modelo anatómico…');
    try {
      this.mod ??= await import('../core/neckAtlas');
      await new Promise((r) => setTimeout(r, 0));
      this.model = this.mod.buildNeckModel({
        vol: v, labels, structs: this.d.structs(), names: this.d.names(), midX: this.d.midX(),
        manual: this.manual, tumorDisplaces: ($('md-tumor') as HTMLSelectElement).value === 'desloca',
      });
      this.render();
      this.report();
      const m = this.model;
      this.d.log(`Modelo anatómico do pescoço: ${m.landmarks.filter((l) => l.pos).length} marcos, ${m.imageAnchors.length} estruturas da imagem como âncoras${m.looMeanMm !== null ? `, erro de ancoragem ≈ ${fmt(m.looMeanMm, 1)} mm` : ''}.`);
    } catch (e) {
      $('md-summary').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
      this.renderLandmarks();
    } finally {
      this.d.busy(false);
    }
  }

  clear() {
    this.model = null;
    this.d.viewer.clearCustom('modelo:');
    if (($('md-only') as HTMLInputElement).checked) {
      ($('md-only') as HTMLInputElement).checked = false;
      this.d.viewer.isolateCustom(null);
    }
    $('md-summary').innerHTML = '';
    $('md-table').innerHTML = '';
    $('md-lm').innerHTML = '';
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

  private render() {
    const V = this.d.viewer;
    V.clearCustom('modelo:');
    if (!this.model || !this.mod) return;
    const halo = ($('md-halo') as HTMLInputElement).checked;
    const { tubeMesh, ellipsoidMesh } = this.mod;
    for (const s of this.model.structures) {
      if (!this.isShown(s)) continue;
      const op = s.source === 'atlas' ? 0.8 : 1;
      if (s.mesh) V.setCustomMesh(`modelo:${s.id}`, s.mesh, s.color, op);
      else if (s.pts && s.pts.length >= 2) V.setCustomMesh(`modelo:${s.id}`, tubeMesh(s.pts, s.r!), s.color, op);
      else if (s.pts?.length) {
        const r = s.r?.[0] ?? 4;
        V.setCustomMesh(`modelo:${s.id}`, ellipsoidMesh(s.pts[0], [r, r, r]), s.color, s.source === 'imagem' ? 1 : 0.6);
      }
      if (halo && s.source !== 'imagem') {
        if (s.pts && s.pts.length >= 2 && !s.mesh) V.setCustomMesh(`modelo:halo:${s.id}`, tubeMesh(s.pts, s.pts.map((_, i) => (s.r?.[i] ?? 1) + (s.sigma[i] ?? s.sigmaMm))), s.color, 0.12);
        else if (s.kind === 'paratiroide' && s.pts?.length) V.setCustomMesh(`modelo:halo:${s.id}`, ellipsoidMesh(s.pts[0], [s.sigmaMm, s.sigmaMm, s.sigmaMm]), s.color, 0.12);
      }
    }
    this.isolate();
  }

  private isolate() {
    this.d.viewer.isolateCustom(($('md-only') as HTMLInputElement).checked ? 'modelo:' : null);
  }

  private highlight(s: ModelStructure) {
    if (!this.mod || !s.pts) return;
    const V = this.d.viewer;
    V.setCustomMesh('modelo:sel', null);
    if (s.pts.length >= 2) V.setCustomMesh('modelo:sel', this.mod.tubeMesh(s.pts, s.pts.map((_, i) => (s.r?.[i] ?? 1) + 0.8)), '#ffffff', 0.9, true);
    else V.setCustomMesh('modelo:sel', this.mod.ellipsoidMesh(s.pts[0], [5, 5, 5]), '#ffffff', 0.9, true);
  }

  private renderLandmarks() {
    const m = this.model;
    const LM = this.mod?.LANDMARKS ?? [];
    const rows = LM.map((l) => {
      const r = m?.landmarks.find((x) => x.key === l.key);
      const src = r ? (r.source === 'manual' ? '<b>à mão</b>' : r.source === 'auto' ? esc(r.how ?? 'auto') : '<span class="warnc">em falta</span>') : this.manual[l.key] ? '<b>à mão</b>' : '—';
      const loo = r?.looMm !== undefined ? `${fmt(r.looMm, 1)} mm` : '';
      const btn = l.manual ? `<button class="btn sm" data-lm="${l.key}" title="Usar a posição do cursor das vistas 2D">usar cursor</button>${this.manual[l.key] ? ` <button class="btn sm" data-lm="${l.key}" data-act="clear">auto</button>` : ''}` : '';
      return `<tr><td>${esc(l.name)}</td><td>${src}</td><td>${loo}</td><td>${btn}</td></tr>`;
    });
    $('md-lm').innerHTML = `<p class="small muted">Para corrigir um marco: clique no ponto certo nas vistas 2D (axial/coronal/sagital) e prima «usar cursor». A última coluna é o erro de previsão desse marco a partir dos outros (validação cruzada).</p><table class="tbl small"><tr><th>Marco</th><th>Origem</th><th>Erro</th><th></th></tr>${rows.join('')}</table>`;
  }

  private report() {
    const m = this.model!;
    const S = m.structures;
    const n = (src: string) => S.filter((s) => s.source === src).length;
    const near = S.filter((s) => s.critical && s.tumorMinMm !== null && s.tumorMinMm < 5).sort((a, b) => (a.tumorMinMm ?? 0) - (b.tumorMinMm ?? 0));
    $('md-summary').innerHTML =
      `<table class="tbl small">` +
      `<tr><td>Estruturas</td><td>${S.length}: ${n('imagem')} da imagem · ${n('relação')} por relação com a imagem · ${n('atlas')} só do atlas</td></tr>` +
      `<tr><td>Âncoras</td><td>${m.landmarks.filter((l) => l.pos).length} marcos${m.imageAnchors.length ? ` + ${esc(m.imageAnchors.join(', '))}` : ''}</td></tr>` +
      `<tr><td>Erro de ancoragem</td><td>${m.looMeanMm !== null ? `${fmt(m.looMeanMm, 1)} mm médio, ${fmt(m.looMaxMm, 1)} mm máx. (validação cruzada nos marcos)` : '—'}</td></tr>` +
      `</table>` +
      (near.length ? `<div class="alert warn small"><b>Junto do tumor (&lt; 5 mm):</b> ${near.map((s) => `${esc(s.name)} ${s.inTumor ? '(atravessa — ' + (s.displaced ? 'deslocado no modelo' : 'possível invasão') + ')' : fmt(s.tumorMinMm, 1) + ' mm'}`).join('; ')}</div>` : '') +
      (m.warnings.length ? `<ul class="small">${m.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '') +
      `<p class="small muted">Estruturas «por relação» e «atlas» são <b>inferidas</b> (não visíveis na TAC): a auréola mostra a incerteza. Confirmar sempre clinicamente (neuromonitorização, Doppler, identificação cirúrgica).</p>`;
    const order: Record<string, number> = { nervo: 0, paratiroide: 1, artéria: 2, veia: 3, glândula: 4, músculo: 5, cartilagem: 6, víscera: 7 };
    const rows = [...S].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name)).map((s) => {
      const flags = [s.inTumor ? `<span class="warnc">${s.displaced ? 'deslocado pelo tumor' : 'no tumor'}</span>` : '', s.conflicts ? `${s.conflicts} pt. ajustados à imagem` : '', s.note ? `<span class="muted" title="${esc(s.note)}">ⓘ</span>` : ''].filter(Boolean).join(' ');
      const src = s.source === 'imagem' ? `<span title="${esc(s.imageName ?? '')}">${SOURCE_TXT[s.source]}</span>` : SOURCE_TXT[s.source];
      return `<tr data-id="${s.id}" style="cursor:pointer"><td><i class="sw" style="background:${s.color}"></i> ${esc(s.name)}${s.critical ? ' <b class="warnc" title="estrutura crítica">!</b>' : ''}</td><td>${src}</td><td>±${fmt(s.sigmaMm, 0)} mm</td><td>${s.tumorMinMm !== null ? fmt(s.tumorMinMm, 0) + ' mm' : '—'}</td><td>${flags}</td></tr>`;
    });
    $('md-table').innerHTML = `<table class="tbl small"><tr><th>Estrutura</th><th>Origem</th><th>Incerteza</th><th>Tumor</th><th></th></tr>${rows.join('')}</table>`;
    this.renderLandmarks();
  }

  /** Converte as estruturas inferidas críticas visíveis em estruturas do plano (alertas, exportação DICOM). */
  async toStructures() {
    const v = this.d.volume();
    if (!this.model || !v || !this.mod) return;
    const pick = this.model.structures.filter((s) => s.source !== 'imagem' && s.critical && this.isShown(s));
    if (!pick.length) {
      this.d.toast('Nenhuma estrutura crítica inferida visível.');
      return;
    }
    this.d.busy(true, 'A criar estruturas…');
    let n = 0;
    try {
      for (const s of pick) {
        const vox = this.mod.modelStructureVoxels(v, s);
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
