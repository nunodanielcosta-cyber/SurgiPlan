import { airwayFeatures, airwayReport, type AirwayReport } from '../core/airway';
import type { Vec3, Volume } from '../core/volume';

export interface AirwayDeps {
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  redraw: () => void;
  goTo: (p: Vec3) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number | undefined, d = 1) => (x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const REG_KEY = 'surgiplan-registo-via-aerea-v1';

export interface AirwayOutcome {
  cormack: string;
  difficult: string;
  technique: string;
  attempts: string;
  tracheostomy: string;
  notes: string;
}
const OUTCOME_FIELDS: (keyof AirwayOutcome)[] = ['cormack', 'difficult', 'technique', 'attempts', 'tracheostomy', 'notes'];

/** Painel "Via aérea e traqueotomia": relatório da TAC + registo local de desfechos. */
export class AirwayTool {
  report: AirwayReport | null = null;

  constructor(private d: AirwayDeps) {
    $('aw-run').addEventListener('click', () => this.run());
    $('aw-save').addEventListener('click', () => this.saveOutcome());
    $('aw-csv').addEventListener('click', () => this.exportCsv());
    this.renderCount();
  }

  run() {
    const v = this.d.volume(), L = this.d.labels();
    if (!v || !L) {
      this.d.toast('Carregue primeiro a TAC.');
      return;
    }
    this.report = airwayReport(v, L, this.d.structs(), this.d.names(), this.d.midX());
    this.render();
    this.d.redraw();
    const r = this.report;
    this.d.log(
      `Relatório de via aérea · área mínima ${fmt(r.minArea?.areaMm2, 0)} mm² (${r.minArea?.level ?? '—'})` +
        `${r.stenosisPct !== undefined ? ` · estreitamento ${fmt(r.stenosisPct, 0)} %` : ''}` +
        `${r.alerts.length ? ` <span class="m">· ${r.alerts.length} alerta(s)</span>` : ''}`,
    );
  }

  /** Marcadores para a cena 3D. */
  markers(): { p: Vec3; label: string; color: number }[] {
    const r = this.report;
    if (!r) return [];
    const out: { p: Vec3; label: string; color: number }[] = [];
    if (r.cricothyroid) out.push({ p: r.cricothyroid.point, label: 'Membrana cricotiroideia', color: 0x34d399 });
    if (r.tracheostomy) out.push({ p: r.tracheostomy.point, label: 'Traqueotomia (2.º–3.º anel)', color: 0x60a5fa });
    return out;
  }

  private render() {
    const r = this.report!;
    const el = $('aw-report');
    const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
    const tr = r.tracheostomy;
    el.innerHTML =
      (r.alerts.length ? r.alerts.map((a) => `<div class="alert warn">⚠ ${a}</div>`).join('') : '<div class="alert ok">Sem alertas automáticos.</div>') +
      `<table class="tbl">` +
      row('Área mínima', `${fmt(r.minArea?.areaMm2, 0)} mm² · ${r.minArea?.level ?? '—'} (z ${fmt(r.minArea?.z, 0)} mm)${r.minArea?.tumorAdjacent ? ' · <b>junto ao tumor</b>' : ''}`) +
      row('Diâmetros no ponto mínimo', `${fmt(r.minArea?.transverseMm)} × ${fmt(r.minArea?.apMm)} mm (transverso × AP)`) +
      row('Referência traqueal', `${fmt(r.referenceAreaMm2, 0)} mm² · estreitamento ${fmt(r.stenosisPct, 0)} %`) +
      row('Subglote (cricoide)', r.subglottic ? `${fmt(r.subglottic.transverseMm)} × ${fmt(r.subglottic.apMm)} mm · ${fmt(r.subglottic.areaMm2, 0)} mm²` : '—') +
      row('Membrana cricotiroideia', r.cricothyroid ? `altura ${fmt(r.cricothyroid.heightMm)} mm · profundidade ${fmt(r.cricothyroid.skinDepthMm)} mm` : '—') +
      row('Pele → traqueia (2.º–3.º anel)', tr ? `${fmt(tr.skinToTracheaMm)} mm · istmo da tiroide ${tr.isthmusMm ? fmt(tr.isthmusMm) + ' mm' : 'não interposto'}` : '—') +
      row('Tronco braquiocefálico', tr?.bct ? `topo ${fmt(tr.bct.distanceBelowSiteMm, 0)} mm abaixo do local${tr.bct.aboveNotchMm !== undefined ? ` · ${fmt(tr.bct.aboveNotchMm, 0)} mm em relação à fúrcula` : ''}${tr.bct.high ? ' · <b>alto</b>' : ''}` : '—') +
      row('Hioide → mento', `${fmt(r.hyomentalMm)} mm`) +
      row('Incisura tiroide → mento', `${fmt(r.thyromentalMm)} mm`) +
      row('Tumor → via aérea', r.tumorToAirwayMm?.length ? r.tumorToAirwayMm.map((t) => `${t.name}: ${fmt(t.mm)} mm`).join('<br>') : '—') +
      `</table>` +
      (r.missing.length ? `<p class="muted small">Sem: ${r.missing.join(', ')} — corra a IA (ossos e vasos, craniofacial, grandes vasos, clavículas) para completar.</p>` : '') +
      `<p class="muted small">TAC em decúbito, posição neutra, respiração livre. Distâncias hio/tiromentonianas medidas no osso/cartilagem — não comparáveis diretamente aos testes à cabeceira.</p>` +
      this.chart();
  }

  /** Perfil da área da via aérea ao longo de z, com os marcos. */
  private chart(): string {
    const r = this.report!;
    const P = r.profile;
    if (P.length < 3) return '';
    const W = 290, H = 150, padL = 34, padB = 18;
    const zMin = P[0].z, zMax = P[P.length - 1].z;
    const aMax = Math.max(...P.map((s) => s.areaMm2)) * 1.05;
    const X = (a: number) => padL + (a / aMax) * (W - padL - 6);
    const Y = (z: number) => 6 + ((zMax - z) / (zMax - zMin || 1)) * (H - padB - 12);
    const path = P.map((s, i) => `${i ? 'L' : 'M'}${X(s.areaMm2).toFixed(1)},${Y(s.z).toFixed(1)}`).join('');
    const mark = (z: number | undefined, label: string) =>
      z === undefined || z < zMin || z > zMax ? '' : `<line x1="${padL}" x2="${W - 6}" y1="${Y(z)}" y2="${Y(z)}" class="lm"/><text x="${W - 8}" y="${Y(z) - 2}" class="lmt">${label}</text>`;
    const L = r.landmarks;
    let svg = `<svg viewBox="0 0 ${W} ${H}" class="awsvg" role="img" aria-label="Área da via aérea ao longo do eixo craniocaudal">`;
    svg += `<line x1="${padL}" y1="${H - padB}" x2="${W - 6}" y2="${H - padB}" class="ax"/><line x1="${padL}" y1="6" x2="${padL}" y2="${H - padB}" class="ax"/>`;
    svg += mark(L.hyoidZ, 'hioide') + mark(L.thyroidNotchZ, 'incisura tiroide') + mark(L.cricoidBottomZ, 'cricoide') + mark(r.tracheostomy?.z, 'traqueotomia');
    if (r.referenceAreaMm2) svg += `<line x1="${X(r.referenceAreaMm2)}" x2="${X(r.referenceAreaMm2)}" y1="6" y2="${H - padB}" class="ref"/>`;
    svg += `<path d="${path}" class="area"/>`;
    if (r.minArea) svg += `<circle cx="${X(r.minArea.areaMm2)}" cy="${Y(r.minArea.z)}" r="3.5" class="min"/>`;
    svg += `<text x="${padL}" y="${H - 4}" class="lab">0</text><text x="${W - 6}" y="${H - 4}" class="lab" text-anchor="end">${aMax.toFixed(0)} mm²</text>`;
    svg += `<text x="2" y="12" class="lab">sup.</text><text x="2" y="${H - padB}" class="lab">inf.</text></svg>`;
    return svg;
  }

  // ---------------- registo local de desfechos
  outcome(): AirwayOutcome {
    return Object.fromEntries(OUTCOME_FIELDS.map((k) => [k, ($(`aw-${k}`) as HTMLInputElement).value])) as unknown as AirwayOutcome;
  }
  setOutcome(o: Partial<AirwayOutcome> | undefined) {
    for (const k of OUTCOME_FIELDS) ($(`aw-${k}`) as HTMLInputElement).value = o?.[k] ?? '';
  }

  private registry(): { id: string; month: string; features: Record<string, number | null>; outcome: AirwayOutcome }[] {
    try {
      return JSON.parse(localStorage.getItem(REG_KEY) ?? '[]');
    } catch {
      return [];
    }
  }

  private renderCount() {
    $('aw-count').textContent = `${this.registry().length} caso(s) no registo deste navegador`;
  }

  private saveOutcome() {
    if (!this.report) {
      this.d.toast('Analise primeiro a via aérea.');
      return;
    }
    const o = this.outcome();
    if (!o.cormack && !o.difficult && !o.tracheostomy) {
      this.d.toast('Preencha pelo menos um desfecho.');
      return;
    }
    // sem identificadores do doente: id aleatório e apenas o mês
    const entry = {
      id: Math.random().toString(36).slice(2, 10),
      month: new Date().toISOString().slice(0, 7),
      features: airwayFeatures(this.report),
      outcome: o,
    };
    try {
      const reg = this.registry();
      reg.push(entry);
      localStorage.setItem(REG_KEY, JSON.stringify(reg));
      this.d.toast('Caso guardado no registo local (anónimo).', true);
    } catch {
      this.d.toast('Não foi possível guardar neste navegador — exporte o CSV.');
    }
    this.renderCount();
  }

  private exportCsv() {
    const reg = this.registry();
    if (!reg.length) {
      this.d.toast('O registo está vazio.');
      return;
    }
    const fKeys = Object.keys(reg[0].features);
    const head = ['id', 'mes', ...fKeys, ...OUTCOME_FIELDS];
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [head.join(';'), ...reg.map((e) => [e.id, e.month, ...fKeys.map((k) => e.features[k]), ...OUTCOME_FIELDS.map((k) => e.outcome[k])].map(esc).join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\n')], { type: 'text/csv' }));
    a.download = 'surgiplan-registo-via-aerea.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}
