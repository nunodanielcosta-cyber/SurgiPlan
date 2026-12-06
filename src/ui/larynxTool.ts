import {
  applyResection, centerPathInAir, endoscopePath, exposure, extensionAdvice, larynxFrame, lumenMask, pharynxDefect, resectionMargin, resectionMask, resectionOptions,
  RESECTIONS, sliceAt as sliceAtZ, stageT, stomaPlan, tumorExtent, tumorIdsFrom, voxPos as voxPosOf,
  type ClinicalInput, type ExposureResult, type ExtensionAdvice, type LarynxFrame, type LarynxInput, type Mobility, type PharynxDefect,
  type ResectionKey, type ResectionOption, type StomaResult, type TStage, type TumorExtent,
} from '../core/larynx';
import {
  applyEndoscopy, autoCartilage, cartilageSigns, doseRisk, ENDO_REGIONS, flapDesign, flapTemplateSVG, mriAssessment, partialPlan, recipientVessels, registryCSV, registryStats,
  transoralPlan, RECORD_FIELDS, type CartilageSign, type DoseRisk, type EndoMap, type FlapDesign, type LarynxRecord, type MriSequence, type PartialPlan, type TransoralPlan,
} from '../core/larynxPlus';
import { endoMapSVG } from './larynxMap';
import { meshLabel } from '../core/meshing';
import { mergeMeshes, segmentMesh } from '../core/fibula';
import type { Diff } from '../core/edits';
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface LarynxDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  /** distâncias tiromentoniana/hiomentoniana do relatório de via aérea (se feito) */
  airway: () => { thyromentalMm?: number; hyomentalMm?: number } | null;
  commit: (d: Diff, text: string) => number;
  protectMask: () => Uint8Array | null;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  goTo: (p: Vec3) => void;
  /** cria uma estrutura com estes voxels (cartilagens automáticas) */
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string }) => Promise<number | null>;
  /** dose (Gy) num ponto, se houver RTDOSE */
  doseAt: (p: Vec3) => number | null;
  /** 2.ª série registada na grelha da TAC (RM) */
  secondary: () => { data: Float32Array; modality: string; label: string } | null;
  patientName: () => string;
}
const REG_KEY = 'surgiplan-registo-laringe-v1';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | undefined | null, d = 0) => (x === undefined || x === null || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const PRE = 'lx-';
const TOTALS: ResectionKey[] = ['total', 'total-faringe-parcial', 'faringolaringectomia'];
/** medida que a TAC não garante: assinalada a âmbar com explicação */
const unc = (v: string, why: string) => `<span class="lx-unc" title="${esc(why)}">${v} <i>?</i></span>`;
const VERDICT_CLASS: Record<ResectionOption['verdict'], string> = { possível: 'ok', 'a confirmar': 'warn', 'não indicada': 'no' };

export interface LarynxState {
  clinical: ClinicalInput;
  side: string;
  resection: ResectionKey | '';
  endo?: EndoMap;
}

/**
 * Painéis "Laringe e hipofaringe" (Oncologia) e "Faringe e traqueostoma" (Reconstrução): subsítios e
 * T sugerido, opções de laringectomia com critérios, pré-visualização e aplicação da peça, margem,
 * defeito faríngeo, traqueostoma/prótese fonatória, exposição transoral e endoscopia virtual.
 */
export class LarynxTool {
  frame: LarynxFrame | null = null;
  extent: TumorExtent | null = null;
  stage: TStage | null = null;
  ext: ExtensionAdvice | null = null;
  options: ResectionOption[] = [];
  expo: ExposureResult | null = null;
  defect: PharynxDefect | null = null;
  stoma: StomaResult | null = null;
  margin: { marginMm: number; covered: number } | null = null;
  private mask: Uint8Array | null = null;
  private maskKey: string = '';
  private path: Vec3[] = [];
  private endoTimer = 0;
  /** extensão só da TAC (antes de juntar a endoscopia) */
  private ctExtent: TumorExtent | null = null;
  endoMap: EndoMap = {};
  signs: CartilageSign[] = [];
  mri: { seq: MriSequence; findings: ReturnType<typeof mriAssessment> } | null = null;
  tlm: TransoralPlan | null = null;
  partial: PartialPlan | null = null;
  flap: FlapDesign | null = null;
  dose: DoseRisk | null = null;
  vessels: { name: string; mm: number }[] = [];

  constructor(private d: LarynxDeps) {
    $('lx-run').onclick = () => this.run();
    for (const id of ['lx-mob', 'lx-aryt', 'lx-rt', 'lx-lung']) $(id).addEventListener('change', () => this.frame && this.evaluate());
    $('lx-side').onchange = () => this.frame && this.evaluate();
    $('lx-res').onchange = () => {
      this.clearPreview();
      this.renderResection();
    };
    $('lx-preview').onclick = () => this.preview();
    $('lx-apply').onclick = () => this.apply();
    $('lx-clear').onclick = () => this.clearPreview();
    $('lx-expo').onclick = () => this.showExposure();
    $('lx-endo').onclick = () => (this.d.viewer.endoscopeActive ? this.stopEndo() : this.startEndo());
    $('lx-endo-pos').oninput = () => this.placeEndo();
    $('lx-endo-play').onclick = () => this.togglePlay();
    $('lx-recon-run').onclick = () => this.reconstruction();
    $('lx-auto').onclick = () => void this.autoCart();
    $('lx-mri').onclick = () => this.runMri();
    $('lx-tlm').onclick = () => this.runTlm();
    $('lx-steps').onclick = () => this.runPartial();
    $('lx-flap-svg').onclick = () => this.downloadTemplate();
    $('lx-mdt').onclick = () => void this.mdtReport();
    $('lx-reg-save').onclick = () => this.saveRecord();
    $('lx-reg-csv').onclick = () => this.exportCsv();
    $('lx-endo-clear').onclick = () => {
      this.endoMap = {};
      this.mapChanged();
    };
    const toggle = (t: Element | null) => {
      const g = (t as HTMLElement | null)?.closest<SVGGElement>('[data-r]');
      if (!g) return;
      const id = g.dataset.r!;
      this.endoMap[id] = !this.endoMap[id];
      if (!this.endoMap[id]) delete this.endoMap[id];
      this.mapChanged();
    };
    $('lx-map').addEventListener('click', (e) => toggle(e.target as Element));
    $('lx-map').addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') {
        e.preventDefault();
        toggle(e.target as Element);
      }
    });
    this.renderMap();
    this.renderRegistry();
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.d.viewer.endoscopeActive) this.stopEndo();
    });
  }

  private input(): LarynxInput | null {
    const vol = this.d.volume(), labels = this.d.labels();
    if (!vol || !labels) return null;
    return { vol, labels, structs: this.d.structs(), names: this.d.names(), midX: this.d.midX() };
  }

  clinical(): ClinicalInput {
    return {
      mobility: ($('lx-mob') as HTMLSelectElement).value as Mobility,
      arytenoidFixed: ($('lx-aryt') as HTMLInputElement).checked,
      priorRT: ($('lx-rt') as HTMLInputElement).checked,
      lungOk: ($('lx-lung') as HTMLInputElement).checked,
    };
  }

  private side(): 'direito' | 'esquerdo' {
    const v = ($('lx-side') as HTMLSelectElement).value;
    if (v === 'direito' || v === 'esquerdo') return v;
    return this.extent?.side === 'esquerdo' ? 'esquerdo' : 'direito';
  }

  /** 1 · referências + tumor */
  run() {
    const inp = this.input();
    if (!inp) {
      this.d.toast('Carregue e segmente primeiro a TAC.');
      return;
    }
    this.d.busy(true, 'A analisar a laringe e a hipofaringe…');
    try {
      this.frame = larynxFrame(inp);
      if (!this.frame) {
        $('lx-report').innerHTML = `<div class="alert warn">Não encontrei as cartilagens tiroide e cricoide. Marque-as como estruturas (IA de segmentação ou pincel, nomes «Cartilagem tiroide» e «Cartilagem cricoide»).</div>`;
        this.d.toast('Faltam as cartilagens da laringe.');
        return;
      }
      this.path = endoscopePath(this.frame);
      const ids = tumorIdsFrom(inp.names);
      this.ctExtent = tumorExtent(inp, this.frame, ids);
      this.signs = inp.structs ? cartilageSigns(inp.vol, inp.structs, inp.names, ids, inp.midX) : [];
      this.renderMap();
      this.evaluate();
      const t = this.stage;
      this.d.log(
        `Laringe/hipofaringe · glote z ${fmt(this.frame.zg)} mm` +
          (this.extent && t ? ` · ${t.t} ${esc(t.site)} (sugerido) · ${this.extent.bySubsite.map((s) => `${s.subsite} ${fmt(s.pct)} %`).join(', ')}` : ' · sem tumor marcado'),
      );
      this.d.toast(this.extent ? `T sugerido: ${t!.t} (${t!.site}).` : 'Referências da laringe prontas. Marque o tumor para o estadiamento.', true);
    } finally {
      this.d.busy(false);
    }
  }

  /** recalcula o que depende dos dados clínicos */
  private evaluate() {
    this.extent = applyEndoscopy(this.ctExtent, this.endoMap);
    const f = this.frame!, e = this.extent, c = this.clinical();
    this.stage = e ? stageT(e, c) : null;
    this.ext = e && this.stage ? extensionAdvice(e, f, this.stage) : null;
    this.options = e ? resectionOptions(e, c, this.expo) : RESECTIONS.map((r) => ({ key: r.key, name: r.name, verdict: 'a confirmar' as const, criteria: [{ text: 'Marque o tumor para avaliar os critérios.', ok: null }] }));
    this.render();
  }

  private render() {
    const f = this.frame!, e = this.extent, t = this.stage;
    const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
    let h = '';
    if (f.notes.length) h += f.notes.map((n) => `<div class="alert warn">⚠ ${esc(n)}</div>`).join('');
    h += `<table class="tbl">` +
      row('Hioide · incisura tiroide', `z ${fmt(f.hyoidZ)} · ${fmt(f.notchZ)} mm`) +
      row('Plano glótico (estimado)', unc(`z ${fmt(f.zg)} mm`, 'Estimado a meio da altura anterior da cartilagem tiroide e no corte mais estreito do lúmen; confirmar com a endoscopia.')) +
      row('Cricoide (bordo inferior)', `z ${fmt(f.cricoidBottomZ)} mm`) +
      (f.sternalNotchZ !== undefined ? row('Fúrcula esternal', `z ${fmt(f.sternalNotchZ)} mm`) : '') +
      `</table>`;
    if (this.signs.length)
      h += `<p class="ck-h">Cartilagem junto ao tumor (TAC)</p><table class="tbl">${this.signs
        .map((g) => row(esc(g.cartilage), g.sign === 'sem alteração' ? `sem assimetria (${fmt(g.nearHU)} vs ${fmt(g.mirrorHU)} HU)` : unc(`<b>${g.sign}</b> (${fmt(g.nearHU)} vs ${fmt(g.mirrorHU)} HU do lado oposto)`, 'Sinal indireto e pouco específico: a ossificação da cartilagem é muitas vezes assimétrica. Confirmar na RM (T2).')))
        .join('')}</table>`;
    if (!e || !t) {
      h += `<p class="muted small">Sem tumor marcado: use o pincel do cartão «Tumor e oncologia» (estrutura com «Tumor» no nome).</p>`;
      $('lx-report').innerHTML = h;
      this.renderResection();
      return;
    }
    h += `<div class="lx-t"><b>${esc(t.t)}</b><span>${esc(t.site)} · sugerido${Object.keys(this.endoMap).length ? ' (TAC + endoscopia)' : e.voxels ? ' (TAC)' : ' (endoscopia)'}</span></div>`;
    h += `<ul class="small lx-why">${t.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
    h += t.caveats.map((c) => `<div class="alert warn small">? ${esc(c)}</div>`).join('');
    h += `<p class="ck-h">Subsítios</p><div class="lx-bars">${e.bySubsite
      .map((s) => `<div><span>${esc(s.subsite)}</span><i style="--w:${s.endo ? 100 : Math.max(2, s.pct)}%" class="${s.endo ? 'endo' : ''}"></i><b>${s.endo ? 'endo' : fmt(s.pct) + ' %'}</b></div>`)
      .join('')}</div>`;
    const cartWhy = 'A TAC não distingue com segurança contacto de invasão da cartilagem (sobretudo não ossificada); a RM ajuda.';
    const spaceWhy = 'Espaços pré-epiglótico/paraglótico estimados pela geometria: a gordura destes espaços vê-se melhor na RM.';
    h += `<table class="tbl">` +
      row('Maior diâmetro · volume', `${fmt(e.maxDiameterMm)} mm · ${fmt(e.volumeCm3, 1)} cm³`) +
      row('Lado · linha média', `${e.side}${e.crossesMidline ? ' · <b>cruza a linha média</b>' : ''}`) +
      row('Comissuras', `${e.anteriorCommissure ? '<b>anterior</b>' : 'anterior livre'} · ${e.posteriorCommissure ? '<b>posterior</b>' : 'posterior livre'}`) +
      row('Espaço pré-epiglótico', unc(`${fmt(e.preEpiglotticMm, 1)} mm`, spaceWhy)) +
      row('Espaço paraglótico', unc(`${fmt(e.paraglotticMm, 1)} mm por fora do lúmen`, spaceWhy)) +
      row('Cartilagem tiroide', e.thyroidCartMm <= 1.5 ? unc('<b>contacto</b>', cartWhy) : `${fmt(e.thyroidCartMm, 1)} mm`) +
      row('Cricoide', e.cricoidMm <= 1.5 ? unc('<b>contacto</b>', cartWhy) : `${fmt(e.cricoidMm, 1)} mm`) +
      row('Extensão subglótica', `${fmt(e.subglotticExtMm)} mm abaixo da glote`) +
      row('Fora do esqueleto laríngeo', e.extralaryngealMm3 > 50 ? `<b>${fmt(e.extralaryngealMm3 / 1000, 1)} cm³</b>` : 'não') +
      row('Esófago · coluna', `${e.esophagus ? '<b>esófago</b>' : 'esófago livre'} · ${fmt(e.prevertebralMm)} mm da coluna`) +
      (e.carotids.length ? row('Carótidas', e.carotids.map((k) => `${esc(k.name)} ${fmt(k.pct)} %`).join(' · ')) : '') +
      `</table>`;
    if (this.ext) {
      h += `<p class="ck-h">Margem inferior e extensões</p><ul class="small">${this.ext.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
      h += `<table class="tbl">` + row('Tiroidectomia', this.ext.thyroidectomy ? esc(this.ext.thyroidectomy) : 'não indicada pela extensão') + row('Esvaziamento', esc(this.ext.neckLevels)) + `</table>`;
    }
    $('lx-report').innerHTML = h;
    this.renderResection();
  }

  private renderResection() {
    const sel = $('lx-res') as HTMLSelectElement;
    const cur = sel.value;
    sel.innerHTML = this.options.map((o) => `<option value="${o.key}">${esc(o.name)} — ${o.verdict}</option>`).join('');
    if (cur && this.options.some((o) => o.key === cur)) sel.value = cur;
    else {
      // a opção mais conservadora possível
      const best = this.options.find((o) => o.verdict === 'possível') ?? this.options.find((o) => o.verdict === 'a confirmar');
      if (best) sel.value = best.key;
    }
    const o = this.options.find((x) => x.key === sel.value);
    for (const id of ['lx-preview', 'lx-apply', 'lx-expo', 'lx-endo']) ($(id) as HTMLButtonElement).disabled = !this.frame;
    $('lx-criteria').innerHTML = o
      ? `<ul class="ck lx-crit">${o.criteria.map((c) => `<li class="ck-${c.ok === true ? 'ok' : c.ok === false ? 'warn' : 'todo'}"><i>${c.ok === true ? '✓' : c.ok === false ? '✕' : '?'}</i><div><span>${esc(c.text)}</span></div></li>`).join('')}</ul>` +
        (o.elsType ? `<p class="small">Tipo ELS sugerido: <b>${esc(o.elsType)}</b></p>` : '') +
        `<p class="small lx-verdict ${VERDICT_CLASS[o.verdict]}">${o.verdict === 'possível' ? 'Critérios cumpridos pela imagem e dados indicados.' : o.verdict === 'a confirmar' ? 'Faltam dados (endoscopia/clínica) para confirmar.' : 'Pelo menos um critério exclui esta opção.'}</p>`
      : '';
  }

  private selected(): ResectionKey {
    return ($('lx-res') as HTMLSelectElement).value as ResectionKey;
  }

  private ensureMask(): Uint8Array | null {
    const inp = this.input();
    if (!inp || !this.frame) return null;
    const key = this.selected(), side = this.side();
    const k = `${key}|${side}`;
    if (this.mask && this.maskKey === k) return this.mask;
    this.mask = resectionMask(inp, this.frame, key, side, this.extent);
    this.maskKey = k;
    return this.mask;
  }

  /** peça em 3D (semitransparente) + margem */
  preview() {
    if (!this.frame) return this.run();
    const inp = this.input()!;
    this.d.busy(true, 'A desenhar a peça…');
    try {
      const m = this.ensureMask()!;
      const v = inp.vol;
      this.d.viewer.setCustomMesh(PRE + 'peca', meshLabel(m, v.dims, v.spacing, v.origin, [1], 1), '#f59e0b', 0.55, true);
      this.d.viewer.setView('lateral-d');
      this.margin = this.extent ? resectionMargin(inp, m, this.extent?.ids ? new Set(this.extent.ids) : tumorIdsFrom(inp.names)) : null;
      this.defect = TOTALS.includes(this.selected()) ? pharynxDefect(v, this.frame, m, this.clinical().priorRT) : null;
      this.renderMargin();
    } finally {
      this.d.busy(false);
    }
  }

  private renderMargin() {
    const el = $('lx-margin');
    const name = RESECTIONS.find((r) => r.key === this.selected())!.name;
    if (!this.margin) {
      el.innerHTML = `<p class="small">Peça: ${esc(name)}.</p>`;
      return;
    }
    const mg = this.margin;
    const cls = mg.covered < 99.5 ? 'warn' : mg.marginMm < 5 ? 'warn' : 'ok';
    el.innerHTML = `<div class="alert ${cls} small">${esc(name)} · margem mínima ${fmt(mg.marginMm, 1)} mm · ${fmt(mg.covered)} % do tumor dentro da peça${mg.covered < 99.5 ? ' — <b>tumor fora da peça</b>' : mg.marginMm < 5 ? ' — margem próxima' : ''}</div>`;
  }

  /** aplica a peça como passo do plano (entra no histórico, no relatório e na comparação A/B) */
  apply() {
    if (!this.frame) return this.run();
    const inp = this.input()!;
    const m = this.ensureMask()!;
    const diff = applyResection(inp.labels, m, this.d.protectMask());
    if (!diff.indices.length) {
      this.d.toast('A peça não remove tecido (já ressecado?).');
      return;
    }
    if (this.extent) this.margin = resectionMargin(inp, m, this.extent?.ids ? new Set(this.extent.ids) : tumorIdsFrom(inp.names));
    const key = this.selected();
    const name = RESECTIONS.find((r) => r.key === key)!.name;
    const vx = inp.vol.spacing[0] * inp.vol.spacing[1] * inp.vol.spacing[2];
    this.d.commit(diff, `${esc(name)} (${this.side()}) · ${fmt((diff.indices.length * vx) / 1000, 1)} cm³${this.margin ? ` <span class="m">· margem ${fmt(this.margin.marginMm, 1)} mm</span>` : ''}`);
    this.d.viewer.clearCustom(PRE + 'peca');
    this.renderMargin();
    if (TOTALS.includes(key)) this.reconstruction(m);
    this.d.toast(`${name}: aplicada ao plano.`, true);
  }

  clearPreview() {
    this.d.viewer.clearCustom(PRE + 'peca');
    this.mask = null;
    this.maskKey = '';
    $('lx-margin').innerHTML = '';
  }

  /** cartão de reconstrução: defeito faríngeo + traqueostoma/prótese */
  reconstruction(mask?: Uint8Array) {
    if (!this.frame) this.run();
    if (!this.frame) return;
    const inp = this.input()!;
    let key = this.selected();
    if (!TOTALS.includes(key)) {
      key = 'total';
      ($('lx-res') as HTMLSelectElement).value = key;
      this.renderResection();
    }
    const m = mask ?? this.ensureMask()!;
    this.defect = pharynxDefect(inp.vol, this.frame, m, this.clinical().priorRT);
    this.stoma = stomaPlan(inp, this.frame);
    const p = this.defect, s = this.stoma;
    const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
    const teWhy = 'A parede traqueoesofágica só se mede bem com o esófago distendido (ar); colapsado, é estimada até ao centro do esófago.';
    $('lx-recon').innerHTML =
      `<p class="ck-h">Defeito faríngeo — ${esc(RESECTIONS.find((r) => r.key === key)!.name)}</p>` +
      `<table class="tbl">` +
      row('Mucosa que fica (mais estreito)', `<b>${fmt(p.remainingMm)} mm</b> (z ${fmt(p.remainingAtZ)} mm)`) +
      row('Circunferencial', p.circumferential ? '<b>sim</b>' : 'não') +
      row('Comprimento do defeito', `${fmt(p.lengthMm)} mm${p.belowThoracicInlet ? ' · <b>abaixo da entrada torácica</b>' : ''}`) +
      `</table><div class="alert ${p.circumferential || p.remainingMm < 25 ? 'warn' : 'ok'} small">${esc(p.recommendation)}</div>` +
      `<ul class="small">${p.options.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` +
      `<p class="ck-h">Traqueostoma e prótese fonatória</p><table class="tbl">` +
      row('Nível do estoma', `z ${fmt(s.z)} mm (≈ 8 mm abaixo da cricoide)`) +
      row('Traqueia (transverso × AP)', `${fmt(s.transverseMm)} × ${fmt(s.apMm)} mm`) +
      row('Pele → traqueia', `${fmt(s.skinToTracheaMm)} mm`) +
      row('Parede traqueoesofágica', s.teMethod.includes('ar do esófago') ? `${fmt(s.teWallMm, 1)} mm` : unc(`${fmt(s.teWallMm, 1)} mm`, teWhy)) +
      row('Prótese sugerida (punção primária)', s.prosthesisMm ? `<b>${fmt(s.prosthesisMm, 1)} mm</b>` : '—') +
      `</table><p class="muted small">Medida: ${esc(s.teMethod)}. Na punção primária escolhe-se o tamanho acima (edema); medir de novo com o medidor no bloco.</p>` +
      s.notes.map((n) => `<div class="alert warn small">⚠ ${esc(n)}</div>`).join('');
    // retalho, vasos recetores e dose
    const prior = this.clinical().priorRT;
    this.flap = flapDesign(p, prior);
    const g = inp.vol;
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (let i = 0; i < m.length; i++)
      if (m[i]) {
        const pp = voxPosOf(g, i);
        cx += pp[0];
        cy += pp[1];
        cz += pp[2];
        n++;
      }
    this.vessels = inp.structs && n ? recipientVessels(inp.structs, inp.names, g, [cx / n, cy / n, cz / n]).slice(0, 4) : [];
    const skin: Vec3 = [this.frame.midX, sliceAtZ(this.frame, s.z).yAnt - s.skinToTracheaMm, s.z];
    this.dose = doseRisk(this.frame, this.d.doseAt, Number.isFinite(s.skinToTracheaMm) ? skin : null, prior);
    const fd = this.flap, dr = this.dose;
    $('lx-recon').innerHTML +=
      `<p class="ck-h">Retalho para o defeito</p><table class="tbl">` +
      row('Tipo', `<b>${fd.kind}</b> · ${esc(fd.flap)}`) +
      (fd.widthMm ? row('Ilha cutânea', `<b>${fmt(fd.widthMm)} × ${fmt(fd.lengthMm)} mm</b> (largura × comprimento)`) : '') +
      (this.vessels.length ? row('Vasos recetores mais próximos', this.vessels.map((v) => `${esc(v.name)} ${fmt(v.mm)} mm`).join('<br/>')) : '') +
      `</table>${fd.notes.map((x) => `<p class="small muted">${esc(x)}</p>`).join('')}` +
      `<p class="ck-h">Radioterapia e risco de fístula</p><div class="alert ${dr.risk === 'baixo' ? 'ok' : 'warn'} small">Risco <b>${dr.risk}</b></div><ul class="small">${dr.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    ($('lx-flap-svg') as HTMLButtonElement).disabled = !fd.widthMm;
    this.d.log(`Defeito faríngeo: ${fmt(p.remainingMm)} mm de mucosa${p.circumferential ? ' (circunferencial)' : ''} · ${esc(p.recommendation)} · prótese ${fmt(s.prosthesisMm, 1)} mm`);
  }

  /** linha de vista incisivos → comissura anterior */
  showExposure() {
    if (!this.frame) this.run();
    if (!this.frame) return;
    const inp = this.input()!;
    this.d.busy(true, 'A calcular a exposição transoral…');
    try {
      const aw = this.d.airway();
      this.expo = exposure(inp, this.frame, { thyromentalMm: aw?.thyromentalMm, hyomentalMm: aw?.hyomentalMm, anteriorCommissure: this.extent?.anteriorCommissure });
      const x = this.expo;
      const a = x.incisor ?? x.anteriorCommissure;
      const dir: Vec3 = [x.anteriorCommissure[0] - a[0], x.anteriorCommissure[1] - a[1], x.anteriorCommissure[2] - a[2]];
      const L = Math.hypot(...dir) || 1;
      const n: Vec3 = [dir[0] / L, dir[1] / L, dir[2] / L];
      const color = x.rating === 'favorável' ? '#22c55e' : x.rating === 'intermédia' ? '#f59e0b' : '#ef4444';
      this.d.viewer.setCustomMesh(PRE + 'linha', mergeMeshes([segmentMesh(a, x.anteriorCommissure, n, n, 1.2, 12)]), color, 0.95, true);
      this.d.viewer.setView('lateral-d');
      if (this.extent) this.options = resectionOptions(this.extent, this.clinical(), x);
      this.renderResection();
      $('lx-expo-report').innerHTML =
        `<div class="alert ${x.rating === 'favorável' ? 'ok' : 'warn'} small"><b>Exposição ${x.rating}</b> · incisivos → comissura anterior ${fmt(x.distanceMm)} mm · ${fmt(x.axisAngleDeg)}° do eixo traqueal</div>` +
        (x.reasons.length ? `<ul class="small">${x.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : '') +
        `<p class="muted small">TAC em posição neutra e boca fechada: a extensão cervical, a abertura da boca e a mobilidade da mandíbula não se avaliam aqui.${aw ? '' : ' Faça o relatório de via aérea para incluir as distâncias tiro/hiomentonianas.'}</p>`;
      this.d.goTo(x.anteriorCommissure);
    } finally {
      this.d.busy(false);
    }
  }

  // ---------------------------------------------------------------- endoscopia virtual
  startEndo() {
    if (!this.frame) this.run();
    if (!this.frame || this.path.length < 3) {
      this.d.toast('Não há lúmen suficiente para a endoscopia virtual.');
      return;
    }
    const inp = this.input()!;
    this.d.busy(true, 'A preparar a endoscopia virtual…');
    try {
      const v = inp.vol;
      this.path = centerPathInAir(inp, this.frame, endoscopePath(this.frame));
      const m = lumenMask(inp, this.frame, this.path[0][2]);
      this.d.viewer.setCustomMesh(PRE + 'endo-mucosa', meshLabel(m, v.dims, v.spacing, v.origin, [1], 1), '#e8a0a0', 1);
      // tumor em destaque dentro do lúmen
      const s = inp.structs;
      if (s) {
        const ids = tumorIdsFrom(inp.names);
        const t = new Uint8Array(s.length);
        let any = false;
        for (let i = 0; i < s.length; i++) if (ids.has(s[i])) (t[i] = 1), (any = true);
        if (any) this.d.viewer.setCustomMesh(PRE + 'endo-tumor', meshLabel(t, v.dims, v.spacing, v.origin, [1], 1), '#a855f7', 1);
      }
      this.d.viewer.isolateCustom(PRE + 'endo');
      $('lx-endo-ctl').classList.remove('hidden');
      $('lx-endo').textContent = 'Sair da endoscopia';
      ($('lx-endo-pos') as HTMLInputElement).max = String(this.path.length - 1);
      ($('lx-endo-pos') as HTMLInputElement).value = '0';
      this.placeEndo();
    } finally {
      this.d.busy(false);
    }
  }

  private placeEndo() {
    if (!this.path.length) return;
    const i = Math.min(this.path.length - 1, Number(($('lx-endo-pos') as HTMLInputElement).value));
    const p = this.path[i];
    const q = this.path[Math.min(this.path.length - 1, i + 6)];
    const look: Vec3 = i + 1 < this.path.length ? q : [p[0], p[1], p[2] - 10];
    this.d.viewer.setEndoscope(p, look, [0, -1, 0], 80);
    const f = this.frame!;
    const where = p[2] > f.hyoidZ ? 'orofaringe' : p[2] > f.zg + 3 ? 'supraglote / vestíbulo' : p[2] > f.zg - 3 ? 'glote' : p[2] > f.cricoidBottomZ ? 'subglote' : 'traqueia';
    $('lx-endo-where').textContent = `${where} · z ${fmt(p[2])} mm`;
  }

  private togglePlay() {
    if (this.endoTimer) {
      clearInterval(this.endoTimer);
      this.endoTimer = 0;
      $('lx-endo-play').textContent = '▶';
      return;
    }
    $('lx-endo-play').textContent = '❚❚';
    this.endoTimer = window.setInterval(() => {
      const el = $('lx-endo-pos') as HTMLInputElement;
      const i = Number(el.value) + 1;
      if (i > Number(el.max)) return this.togglePlay();
      el.value = String(i);
      this.placeEndo();
    }, 90);
  }

  stopEndo() {
    if (this.endoTimer) this.togglePlay();
    this.d.viewer.setEndoscope(null);
    this.d.viewer.isolateCustom(null);
    this.d.viewer.clearCustom(PRE + 'endo');
    $('lx-endo-ctl').classList.add('hidden');
    $('lx-endo').textContent = 'Endoscopia virtual';
  }

  // ---------------------------------------------------------------- cartilagens automáticas
  async autoCart() {
    const inp = this.input();
    if (!inp) return this.d.toast('Carregue e segmente primeiro a TAC.');
    this.d.busy(true, 'A procurar as cartilagens da laringe…');
    try {
      const a = autoCartilage(inp.vol, inp.labels, inp.midX);
      const have = [...inp.names.values()];
      const made: string[] = [];
      const add = async (name: string, re: RegExp, idx: number[], color: string) => {
        if (!idx.length) return;
        if (have.some((n) => re.test(n))) return;
        if ((await this.d.addStructure(name, idx, { color, source: 'auto-laringe' })) !== null) made.push(name);
      };
      await add('Cartilagem tiroide', /cartilagem tiroide/i, a.thyroid, '#93c5fd');
      await add('Cartilagem cricoide', /cricoide/i, a.cricoid, '#60a5fa');
      await add('Osso hioide', /hioide/i, a.hyoid, '#e2e8f0');
      const msg = made.length ? `Marcadas: ${made.join(', ')}.` : 'As cartilagens já estavam marcadas (ou não foram encontradas).';
      $('lx-auto-info').innerHTML = `<p class="small">${esc(msg)}${a.notes.length ? ' ' + a.notes.map(esc).join(' ') : ''} <span class="muted">Reveja nas vistas 2D: a cartilagem não ossificada tem densidade próxima do músculo.</span></p>`;
      this.d.log(`Cartilagens da laringe (automático): ${made.join(', ') || 'nenhuma nova'}`);
      this.d.toast(msg, !!made.length);
    } finally {
      this.d.busy(false);
    }
    this.run();
  }

  // ---------------------------------------------------------------- RM
  runMri() {
    if (!this.frame) this.run();
    if (!this.frame) return;
    const sec = this.d.secondary();
    if (!sec) {
      $('lx-mri-report').innerHTML = '<div class="alert warn small">Importe e registe a RM em Exame › Fusão de imagem (2.ª série) e volte aqui.</div>';
      return;
    }
    const inp = this.input()!;
    const seq = ($('lx-mri-seq') as HTMLSelectElement).value as MriSequence;
    const findings = mriAssessment(sec.data, inp.vol, inp.labels, inp.structs, inp.names, this.frame, seq);
    this.mri = { seq, findings };
    $('lx-mri-report').innerHTML =
      `<p class="small muted">${esc(sec.label)} · leitura ${seq}${sec.modality !== 'MR' ? ' — <b>atenção: a 2.ª série não é RM</b>' : ''}</p><table class="tbl">${findings
        .map((x) => `<tr><td>${esc(x.region)}</td><td class="${x.level === 'warn' ? 'warnc' : ''}">${esc(x.value)}<br/><span class="muted">${esc(x.note)}</span></td></tr>`)
        .join('')}</table><p class="muted small">Depende do registo TAC–RM (confirme o alinhamento nas vistas 2D) e da sequência escolhida.</p>`;
    this.d.log(`RM (${seq}): ${findings.map((x) => `${esc(x.region)} ${esc(x.value)}`).join(' · ')}`);
  }

  // ---------------------------------------------------------------- mapa endoscópico
  private renderMap() {
    const ct = new Set((this.ctExtent?.bySubsite ?? []).filter((s) => s.pct >= 3).map((s) => s.subsite as string));
    $('lx-map').innerHTML = endoMapSVG(this.endoMap, ct, true, this.ctExtent?.side);
    const on = ENDO_REGIONS.filter((r) => this.endoMap[r.id]).map((r) => r.label);
    $('lx-map-info').textContent = on.length ? `Endoscopia: ${on.join(', ')}` : 'Toque nas regiões envolvidas na endoscopia (roxo). A âmbar: subsítios que a TAC sugere.';
  }

  private mapChanged() {
    this.renderMap();
    if (this.frame) {
      this.evaluate();
    } else if (Object.keys(this.endoMap).length) this.d.toast('Analise a laringe para juntar a endoscopia ao estadiamento.');
  }

  // ---------------------------------------------------------------- TLM / TORS
  runTlm() {
    if (!this.frame) this.run();
    if (!this.frame) return;
    if (!this.expo) this.showExposure();
    this.tlm = transoralPlan(this.input()!, this.frame, this.extent, this.expo);
    const t = this.tlm;
    $('lx-tlm-report').innerHTML =
      `<table class="tbl"><tr><td>Abordagem</td><td><b>${esc(t.approach)}</b></td></tr><tr><td>Laringoscópio</td><td>${esc(t.scope)}</td></tr><tr><td>Posição</td><td>${esc(t.position)}</td></tr>` +
      t.lines.map((l) => `<tr><td>${esc(l.label)}</td><td class="${l.level === 'warn' ? 'warnc' : ''}">${esc(l.value)}</td></tr>`).join('') +
      `</table><p class="muted small">Pedículo laríngeo superior estimado na membrana tiro-hioideia (sem angio-TAC); confirme os vasos no exame com contraste.</p>`;
  }

  // ---------------------------------------------------------------- parciais passo a passo
  runPartial() {
    if (!this.frame) this.run();
    if (!this.frame) return;
    const key = this.selected();
    this.partial = partialPlan(this.frame, key);
    this.d.viewer.clearCustom(PRE + 'plano');
    if (!this.partial) {
      $('lx-steps-report').innerHTML = '<p class="small muted">Passo a passo disponível para as laringectomias supraglótica, supracricoides (CHEP/CHP) e hemilaringectomia.</p>';
      return;
    }
    const pp = this.partial, f = this.frame;
    pp.planes.forEach((pl, i) => {
      const s = sliceAtZ(f, pl.z);
      const c: Vec3 = [f.midX, s.cy, pl.z];
      const r = s.wOuter + 8;
      this.d.viewer.setCustomMesh(`${PRE}plano-${i}`, segmentMesh([c[0], c[1], c[2] - 0.4], [c[0], c[1], c[2] + 0.4], [0, 0, 1], [0, 0, 1], r, 40), pl.color, 0.45, true);
    });
    if (pp.pexy) {
      const [a, b] = pp.pexy;
      const v: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const L = Math.hypot(...v) || 1;
      const n: Vec3 = [v[0] / L, v[1] / L, v[2] / L];
      this.d.viewer.setCustomMesh(PRE + 'plano-pexia', segmentMesh(a, b, n, n, 1.4, 12), pp.tension === 'alta' ? '#ef4444' : pp.tension === 'moderada' ? '#f59e0b' : '#22c55e', 0.95, true);
    }
    this.d.viewer.setView('lateral-d');
    $('lx-steps-report').innerHTML =
      `<ol class="small lx-steps">${pp.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` +
      (pp.gapMm !== null
        ? `<div class="alert ${pp.tension === 'baixa' ? 'ok' : 'warn'} small">${esc(pp.pexyName)}: aproximar <b>${fmt(pp.gapMm)} mm</b> (posição neutra) · tensão <b>${pp.tension}</b>${pp.tension !== 'baixa' ? ' — libertar os supra-hioideus, mobilizar a traqueia e fletir o pescoço no fim' : ''}.</div>`
        : '') +
      `<p class="muted small">Planos de corte em 3D: laranja = superior, vermelho = inferior; a linha mostra a pexia.</p>`;
  }

  downloadTemplate() {
    if (!this.flap || !this.flap.widthMm) return;
    const svg = flapTemplateSVG(this.flap, this.flap.flap.split('·')[0].trim());
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    a.download = 'molde-ilha-retalho.svg';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    this.d.toast('Molde 1:1 descarregado (imprimir a 100 %, sem ajustar à página).', true);
  }

  // ---------------------------------------------------------------- registo de desfechos
  private records(): LarynxRecord[] {
    try {
      return JSON.parse(localStorage.getItem(REG_KEY) || '[]');
    } catch {
      return [];
    }
  }

  private saveRecord() {
    const v = (id: string) => ($(id) as HTMLInputElement | HTMLSelectElement).value.trim();
    const num = (id: string) => (v(id) === '' ? null : Number(v(id).replace(',', '.')));
    const key = (($('lx-res') as HTMLSelectElement).value as ResectionKey) || '';
    const r: LarynxRecord = {
      date: new Date().toISOString().slice(0, 10),
      tSuggested: this.stage?.t ?? '',
      technique: RESECTIONS.find((x) => x.key === key)?.name ?? '',
      marginPlannedMm: this.margin ? Math.round(this.margin.marginMm * 10) / 10 : null,
      prosthesisSuggested: this.stoma?.prosthesisMm ?? null,
      reconstruction: this.flap ? `${this.flap.kind} ${this.flap.widthMm ? `${Math.round(this.flap.widthMm)}×${Math.round(this.flap.lengthMm)} mm` : ''}`.trim() : '',
      pT: v('lx-r-pt'),
      margins: v('lx-r-margins'),
      fistula: v('lx-r-fistula'),
      stomaStenosis: v('lx-r-stenosis'),
      prosthesisActual: num('lx-r-prosth'),
      voice: v('lx-r-voice'),
      fois: num('lx-r-fois'),
      specimenMatchPct: num('lx-r-match'),
      prosthesisOffsetMm: num('lx-r-poff'),
    };
    if (!r.pT && !r.margins && !r.fistula && r.prosthesisActual === null && r.specimenMatchPct === null) return this.d.toast('Preencha pelo menos um desfecho.');
    const all = this.records();
    all.push(r);
    try {
      localStorage.setItem(REG_KEY, JSON.stringify(all));
    } catch {
      return this.d.toast('Não foi possível guardar neste navegador.');
    }
    this.renderRegistry();
    this.d.toast('Desfecho guardado no registo local (só neste navegador; sem dados de identificação).', true);
  }

  private renderRegistry() {
    const rs = this.records();
    const st = registryStats(rs);
    const pct = (x: number | null) => (x === null ? '—' : `${fmt(x)} %`);
    $('lx-reg-stats').innerHTML = st.n
      ? `<table class="tbl"><tr><td>Casos</td><td>${st.n}</td></tr><tr><td>T sugerido = pT</td><td>${pct(st.tAgree)}</td></tr><tr><td>Prótese: diferença média</td><td>${st.prosthesisDiff === null ? '—' : fmt(st.prosthesisDiff, 1) + ' mm'}</td></tr><tr><td>Fístula</td><td>${pct(st.fistulaPct)}</td></tr><tr><td>Margens não-R0 (≥ 5 mm)</td><td>${pct(st.closeMarginPct)}</td></tr>${st.specimenMatch !== null ? `<tr><td>Peça conforme o plano (TAC pós-op)</td><td>${pct(st.specimenMatch)}</td></tr>` : ''}${st.prosthesisOffset !== null ? `<tr><td>Prótese: desvio da punção</td><td>${fmt(st.prosthesisOffset, 1)} mm</td></tr>` : ''}</table>`
      : '<p class="small muted">Ainda sem casos registados neste navegador.</p>';
  }

  private exportCsv() {
    const rs = this.records();
    if (!rs.length) return this.d.toast('O registo está vazio.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + registryCSV(rs)], { type: 'text/csv' }));
    a.download = 'registo-laringe.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    void RECORD_FIELDS;
  }

  /** dados do plano para comparar com a TAC pós-operatória (peça, punção, prótese sugerida) */
  postopInputs(): { planned: Uint8Array; puncture: Vec3 | null; prosthesisMm: number | null } | null {
    if (!this.frame) this.run();
    const inp = this.input();
    if (!this.frame || !inp) return null;
    const planned = this.ensureMask();
    if (!planned) return null;
    const st = this.stoma ?? stomaPlan(inp, this.frame);
    const s = sliceAtZ(this.frame, st.z);
    return { planned, puncture: [this.frame.midX, s.yPost, st.z], prosthesisMm: st.prosthesisMm };
  }

  /** preenche o registo de desfechos com o resultado da TAC pós-operatória */
  prefillOutcome(o: { prosthesisMm?: number | null; matchPct?: number | null; offsetMm?: number | null }) {
    const set = (id: string, v: number | null | undefined) => {
      if (v !== null && v !== undefined) ($(id) as HTMLInputElement).value = String(v);
    };
    set('lx-r-prosth', o.prosthesisMm);
    set('lx-r-match', o.matchPct);
    set('lx-r-poff', o.offsetMm);
  }

  // ---------------------------------------------------------------- relatório para a reunião (MDT)
  async mdtReport() {
    if (!this.frame) this.run();
    if (!this.frame) return;
    const v = this.d.viewer;
    const shots: { src: string; cap: string }[] = [];
    this.d.busy(true, 'A preparar o relatório da laringe…');
    try {
      // peça em 3D
      const hadPreview = !!this.mask;
      if (this.extent && this.extent.voxels) {
        this.preview();
        v.setView('lateral-d');
        shots.push({ src: v.screenshot(), cap: `Peça: ${RESECTIONS.find((r) => r.key === this.selected())!.name}` });
        if (!hadPreview) this.clearPreview();
      }
      // endoscopia virtual em 3 níveis
      const wasEndo = v.endoscopeActive;
      if (!wasEndo) this.startEndo();
      if (v.endoscopeActive) {
        const f = this.frame;
        for (const [z, cap] of [
          [f.zg + 14, 'Endoscopia virtual — supraglote'],
          [f.zg + 4, 'Endoscopia virtual — glote'],
          [f.zg - 8, 'Endoscopia virtual — subglote'],
        ] as [number, string][]) {
          let best = 0;
          this.path.forEach((p, i) => {
            if (Math.abs(p[2] - z) < Math.abs(this.path[best][2] - z)) best = i;
          });
          ($('lx-endo-pos') as HTMLInputElement).value = String(best);
          this.placeEndo();
          shots.push({ src: v.screenshot(), cap });
        }
        if (!wasEndo) this.stopEndo();
      }
    } finally {
      this.d.busy(false);
    }
    const e = this.extent, t = this.stage;
    const ct = new Set((this.ctExtent?.bySubsite ?? []).filter((s) => s.pct >= 3).map((s) => s.subsite as string));
    const map = endoMapSVG(this.endoMap, ct, false, this.ctExtent?.side).replace('<svg ', '<svg width="260" height="260" style="color:#333" ');
    const row = (k: string, val: string) => `<tr><td>${k}</td><td>${val}</td></tr>`;
    const opts = this.options
      .map((o) => `<tr><td>${esc(o.name)}</td><td class="${o.verdict === 'possível' ? 'ok' : o.verdict === 'não indicada' ? 'bad' : 'warn'}">${o.verdict}</td><td>${o.criteria.map((c) => `${c.ok === true ? '✓' : c.ok === false ? '✕' : '?'} ${esc(c.text)}`).join('<br/>')}</td></tr>`)
      .join('');
    const name = this.d.patientName();
    const doc = `<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>Laringe/hipofaringe — reunião multidisciplinar</title><style>
body{font:11.5px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:12mm}h1{font-size:17px;margin:0}h2{font-size:13px;margin:12px 0 4px;border-bottom:1px solid #999}
.top{display:grid;grid-template-columns:260px 1fr;gap:14px;align-items:start}.t{font-size:30px;font-weight:800;color:#1d4ed8}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:2px 4px;text-align:left;vertical-align:top}
.shots{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.shots figure{margin:0}.shots img{width:100%;height:42mm;object-fit:cover;border-radius:4px;background:#111}.shots figcaption{font-size:10px;color:#444}
.ok{color:#15803d}.warn,.warnc{color:#b45309}.bad{color:#b91c1c}.muted{color:#555}.leg span{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 3px 0 10px;vertical-align:-1px}
@media print{.noprint{display:none}}</style></head><body>
<p class="noprint"><button onclick="print()">Imprimir / PDF</button></p>
<h1>Laringe e hipofaringe — reunião multidisciplinar</h1><p class="muted">${esc(name || 'Doente')} · ${new Date().toLocaleDateString('pt-PT')}</p>
<div class="top"><div>${map}<div class="leg muted"><span style="background:#a855f7"></span>endoscopia<span style="background:#f59e0b"></span>TAC</div></div><div>
${t && e ? `<div class="t">${esc(t.t)} <span style="font-size:14px;color:#333">${esc(t.site)} (sugerido)</span></div><p>${t.reasons.map(esc).join('; ')}</p>${t.caveats.length ? `<p class="warn">${t.caveats.map(esc).join(' ')}</p>` : ''}` : '<p>Sem tumor marcado.</p>'}
<table>${e ? row('Dimensão', `${fmt(e.maxDiameterMm)} mm · ${e.side}${e.crossesMidline ? ' · cruza a linha média' : ''}`) + row('Comissuras', `${e.anteriorCommissure ? 'anterior' : '—'} ${e.posteriorCommissure ? '· posterior' : ''}`) + row('Cartilagem', `tiroide ${e.thyroidCartMm <= 1.5 ? 'contacto' : fmt(e.thyroidCartMm, 1) + ' mm'} · cricoide ${e.cricoidMm <= 1.5 ? 'contacto' : fmt(e.cricoidMm, 1) + ' mm'}`) : ''}
${row('Mobilidade', esc(this.clinical().mobility))}${this.ext ? row('Margem inferior', this.ext.lines.map(esc).join(' ')) + row('Tiroidectomia', esc(this.ext.thyroidectomy ?? 'não indicada')) + row('Esvaziamento', esc(this.ext.neckLevels)) : ''}
${this.signs.length ? row('Cartilagem (TAC)', this.signs.map((g) => `${esc(g.cartilage)}: ${g.sign}`).join('; ')) : ''}
${this.mri ? row(`RM (${this.mri.seq})`, this.mri.findings.map((x) => `${esc(x.region)}: ${esc(x.value)}`).join('; ')) : ''}
${this.expo ? row('Exposição transoral', `${this.expo.rating}${this.tlm ? ' · ' + esc(this.tlm.scope) : ''}`) : ''}</table></div></div>
<h2>Opções de ressecção</h2><table><tr><th>Técnica</th><th>Veredito</th><th>Critérios</th></tr>${opts}</table>
${this.defect ? `<h2>Reconstrução e traqueostoma</h2><table>${row('Defeito faríngeo', `${fmt(this.defect.remainingMm)} mm de mucosa${this.defect.circumferential ? ', circunferencial' : ''} — ${esc(this.defect.recommendation)}`)}${this.flap ? row('Retalho', `${esc(this.flap.flap)}${this.flap.widthMm ? ` · ilha ${fmt(this.flap.widthMm)} × ${fmt(this.flap.lengthMm)} mm` : ''}`) : ''}${this.dose ? row('Risco de fístula', `${this.dose.risk} — ${this.dose.lines.map(esc).join(' ')}`) : ''}${this.stoma ? row('Prótese fonatória', `${fmt(this.stoma.prosthesisMm, 1)} mm (parede TE ${fmt(this.stoma.teWallMm, 1)} mm)`) : ''}</table>` : ''}
${shots.length ? `<h2>Imagens</h2><div class="shots">${shots.map((x) => `<figure><img src="${x.src}"><figcaption>${esc(x.cap)}</figcaption></figure>`).join('')}</div>` : ''}
<p class="muted" style="margin-top:14px;font-size:9.5px">SurgiPlan — apoio ao planeamento. O T e os critérios são sugestões a partir da imagem e dos dados indicados; confirmar com endoscopia, RM e discussão em reunião.</p>
</body></html>`;
    const w = window.open('', '_blank');
    if (w) {
      w.document.write(doc);
      w.document.close();
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
      a.download = 'laringe-reuniao.html';
      a.click();
    }
  }

  /** novo exame / plano aberto */
  reset() {
    if (this.d.viewer.endoscopeActive) this.stopEndo();
    this.d.viewer.clearCustom(PRE);
    this.frame = this.extent = this.stage = this.ext = this.expo = this.defect = this.stoma = this.margin = null;
    this.mask = null;
    this.maskKey = '';
    this.options = [];
    this.ctExtent = this.mri = this.tlm = this.partial = this.flap = this.dose = null;
    this.signs = [];
    this.vessels = [];
    this.endoMap = {};
    this.renderMap();
    for (const id of ['lx-report', 'lx-criteria', 'lx-margin', 'lx-expo-report', 'lx-recon', 'lx-mri-report', 'lx-tlm-report', 'lx-steps-report']) $(id).innerHTML = '';
    ($('lx-res') as HTMLSelectElement).innerHTML = '';
  }

  serialize(): LarynxState {
    return { clinical: this.clinical(), side: ($('lx-side') as HTMLSelectElement).value, resection: (($('lx-res') as HTMLSelectElement).value as ResectionKey) || '', endo: { ...this.endoMap } };
  }

  restore(s: LarynxState | undefined) {
    if (!s) return;
    ($('lx-mob') as HTMLSelectElement).value = s.clinical.mobility;
    ($('lx-aryt') as HTMLInputElement).checked = s.clinical.arytenoidFixed;
    ($('lx-rt') as HTMLInputElement).checked = s.clinical.priorRT;
    ($('lx-lung') as HTMLInputElement).checked = s.clinical.lungOk !== false;
    ($('lx-side') as HTMLSelectElement).value = s.side;
    if (s.endo) {
      this.endoMap = { ...s.endo };
      this.renderMap();
    }
    if (s.resection) {
      const sel = $('lx-res') as HTMLSelectElement;
      if (!sel.querySelector(`option[value="${s.resection}"]`)) sel.innerHTML = `<option value="${s.resection}"></option>`;
      sel.value = s.resection;
    }
  }

  /** para o relatório */
  summary(): string {
    if (!this.frame) return '';
    const parts: string[] = [];
    const e = this.extent, t = this.stage;
    if (e && t)
      parts.push(
        `<b>Laringe/hipofaringe</b> · ${esc(t.t)} ${esc(t.site)} (sugerido pela imagem: ${esc(t.reasons.join('; '))}) · subsítios: ${e.bySubsite.map((s) => `${esc(s.subsite)} ${fmt(s.pct)} %`).join(', ')} · ` +
          `${fmt(e.maxDiameterMm)} mm · ${e.side}${e.crossesMidline ? ', cruza a linha média' : ''}`,
      );
    else parts.push(`<b>Laringe/hipofaringe</b> · referências: glote z ${fmt(this.frame.zg)} mm, cricoide z ${fmt(this.frame.cricoidBottomZ)} mm`);
    const c = this.clinical();
    parts.push(`Dados clínicos: mobilidade ${c.mobility}${c.arytenoidFixed ? ', aritenoide fixa' : ''}${c.priorRT ? ', radioterapia prévia' : ''}${c.lungOk ? '' : ', função pulmonar limitada'}.`);
    if (this.ext) parts.push(`${this.ext.lines.map(esc).join(' ')} Tiroidectomia: ${esc(this.ext.thyroidectomy ?? 'não indicada')}. Esvaziamento: ${esc(this.ext.neckLevels)}.`);
    const ok = this.options.filter((o) => o.verdict !== 'não indicada').map((o) => `${esc(o.name)} (${o.verdict})`);
    if (e && ok.length) parts.push(`Opções de ressecção: ${ok.join(', ')}.`);
    if (this.expo) parts.push(`Exposição transoral ${this.expo.rating} (${this.expo.reasons.map(esc).join(' ') || 'sem fatores de risco na imagem'}).`);
    if (this.defect) parts.push(`Defeito faríngeo: ${fmt(this.defect.remainingMm)} mm de mucosa${this.defect.circumferential ? ', circunferencial' : ''} — ${esc(this.defect.recommendation)}`);
    if (Object.keys(this.endoMap).length) parts.push(`Endoscopia: ${ENDO_REGIONS.filter((r) => this.endoMap[r.id]).map((r) => esc(r.label)).join(', ')}.`);
    if (this.signs.some((g) => g.sign !== 'sem alteração')) parts.push(`Cartilagem (TAC): ${this.signs.map((g) => `${esc(g.cartilage)} ${g.sign}`).join('; ')}.`);
    if (this.mri) parts.push(`RM ${this.mri.seq}: ${this.mri.findings.map((x) => `${esc(x.region)} ${esc(x.value)}`).join('; ')}.`);
    if (this.tlm) parts.push(`Transoral: ${esc(this.tlm.approach)} · ${esc(this.tlm.scope)}.`);
    if (this.partial && this.partial.gapMm !== null) parts.push(`${esc(this.partial.pexyName)}: ${fmt(this.partial.gapMm)} mm, tensão ${this.partial.tension}.`);
    if (this.flap && this.flap.widthMm) parts.push(`Retalho: ${esc(this.flap.flap)}, ilha ${fmt(this.flap.widthMm)} × ${fmt(this.flap.lengthMm)} mm.`);
    if (this.dose) parts.push(`Risco de fístula (dose/RT): ${this.dose.risk}.`);
    if (this.stoma) parts.push(`Traqueostoma: traqueia ${fmt(this.stoma.transverseMm)} × ${fmt(this.stoma.apMm)} mm; parede TE ${fmt(this.stoma.teWallMm, 1)} mm → prótese ${fmt(this.stoma.prosthesisMm, 1)} mm.`);
    return parts.join('<br/>');
  }
}
