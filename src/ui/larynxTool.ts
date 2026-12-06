import {
  applyResection, centerPathInAir, endoscopePath, exposure, extensionAdvice, larynxFrame, lumenMask, pharynxDefect, resectionMargin, resectionMask, resectionOptions,
  RESECTIONS, stageT, stomaPlan, tumorExtent, tumorIdsFrom,
  type ClinicalInput, type ExposureResult, type ExtensionAdvice, type LarynxFrame, type LarynxInput, type Mobility, type PharynxDefect,
  type ResectionKey, type ResectionOption, type StomaResult, type TStage, type TumorExtent,
} from '../core/larynx';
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
}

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
      this.extent = tumorExtent(inp, this.frame, ids);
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
    if (!e || !t) {
      h += `<p class="muted small">Sem tumor marcado: use o pincel do cartão «Tumor e oncologia» (estrutura com «Tumor» no nome).</p>`;
      $('lx-report').innerHTML = h;
      this.renderResection();
      return;
    }
    h += `<div class="lx-t"><b>${esc(t.t)}</b><span>${esc(t.site)} · sugerido</span></div>`;
    h += `<ul class="small lx-why">${t.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
    h += t.caveats.map((c) => `<div class="alert warn small">? ${esc(c)}</div>`).join('');
    h += `<p class="ck-h">Subsítios</p><div class="lx-bars">${e.bySubsite
      .map((s) => `<div><span>${esc(s.subsite)}</span><i style="--w:${Math.max(2, s.pct)}%"></i><b>${fmt(s.pct)} %</b></div>`)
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
      this.margin = this.extent ? resectionMargin(inp, m, tumorIdsFrom(inp.names)) : null;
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
    if (this.extent) this.margin = resectionMargin(inp, m, tumorIdsFrom(inp.names));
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

  /** novo exame / plano aberto */
  reset() {
    if (this.d.viewer.endoscopeActive) this.stopEndo();
    this.d.viewer.clearCustom(PRE);
    this.frame = this.extent = this.stage = this.ext = this.expo = this.defect = this.stoma = this.margin = null;
    this.mask = null;
    this.maskKey = '';
    this.options = [];
    for (const id of ['lx-report', 'lx-criteria', 'lx-margin', 'lx-expo-report', 'lx-recon']) $(id).innerHTML = '';
    ($('lx-res') as HTMLSelectElement).innerHTML = '';
  }

  serialize(): LarynxState {
    return { clinical: this.clinical(), side: ($('lx-side') as HTMLSelectElement).value, resection: (($('lx-res') as HTMLSelectElement).value as ResectionKey) || '' };
  }

  restore(s: LarynxState | undefined) {
    if (!s) return;
    ($('lx-mob') as HTMLSelectElement).value = s.clinical.mobility;
    ($('lx-aryt') as HTMLInputElement).checked = s.clinical.arytenoidFixed;
    ($('lx-rt') as HTMLInputElement).checked = s.clinical.priorRT;
    ($('lx-lung') as HTMLInputElement).checked = s.clinical.lungOk !== false;
    ($('lx-side') as HTMLSelectElement).value = s.side;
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
    if (this.stoma) parts.push(`Traqueostoma: traqueia ${fmt(this.stoma.transverseMm)} × ${fmt(this.stoma.apMm)} mm; parede TE ${fmt(this.stoma.teWallMm, 1)} mm → prótese ${fmt(this.stoma.prosthesisMm, 1)} mm.`);
    return parts.join('<br/>');
  }
}
