import { buildRTSTRUCT, buildSEG, rtTypeFor, type ExportStructure } from '../core/dicomExport';
import { retrieveSeries, searchSeries, searchStudies, storeInstances, type DicomWebConfig } from '../core/dicomweb';
import type { SeriesRefs } from '../core/dicom';
import type { StructureDef } from '../core/structures';
import type { Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface HospitalDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  structs: () => Uint8Array | null;
  defs: () => StructureDef[];
  refs: () => SeriesRefs | null;
  /** abre uma série descarregada do PACS como se fosse uma pasta DICOM */
  openFiles: (files: ArrayBuffer[]) => Promise<void>;
  /** texto do registo do plano (HTML), na ordem cronológica */
  planLog: () => string[];
  structVolume: (id: number) => number;
  /** secções extra do relatório [título, HTML], vazias omitidas */
  extraSections?: () => [string, string][];
  toast: (m: string, ok?: boolean) => void;
  busy: (on: boolean, msg?: string) => void;
  addStructure?: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string }) => Promise<number | null>;
}

import { accuracy, sliceSpacingFromPositions, volumeUncertainty } from '../core/accuracy';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const CFG = 'surgiplan-pacs-v1';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function download(bytes: Uint8Array | string, name: string, type: string) {
  const blob = new Blob([bytes as BlobPart], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Painel "Integração hospitalar": PACS (DICOMweb), exportação SEG/RTSTRUCT e relatório. */
export class HospitalTool {
  constructor(private d: HospitalDeps) {
    try {
      const c = JSON.parse(localStorage.getItem(CFG) || '{}');
      if (c.url) ($('hp-url') as HTMLInputElement).value = c.url;
    } catch {
      /* sem armazenamento */
    }
    $('hp-search').onclick = () => this.search().catch((e) => this.fail(e));
    $('hp-seg').onclick = () => this.exportSEG();
    $('hp-rt').onclick = () => this.exportRT();
    $('hp-stow').onclick = () => this.send().catch((e) => this.fail(e));
    $('hp-report').onclick = () => this.report();
    ($('hp-import') as HTMLInputElement).onchange = async (e) => {
      const files = [...((e.target as HTMLInputElement).files ?? [])];
      try {
        await this.importBuffers(await Promise.all(files.map((f) => f.arrayBuffer())), false);
      } catch (er) {
        this.fail(er);
      }
    };
  }

  /**
   * Importa RTSTRUCT/SEG como estruturas. Com `auto`, procura-os entre os ficheiros da pasta aberta
   * (ignora o resto em silêncio).
   */
  async importBuffers(bufs: ArrayBuffer[], auto: boolean): Promise<number> {
    const v = this.d.volume();
    if (!v || !this.d.addStructure) return 0;
    const { dicomKind, parseSegmentationObject } = await import('../core/dicomImport');
    const objs = bufs.filter((b) => dicomKind(b));
    if (!objs.length) {
      if (!auto) throw new Error('Nenhum RTSTRUCT ou DICOM SEG nos ficheiros escolhidos.');
      return 0;
    }
    this.d.busy(true, 'A importar contornos…');
    const lines: string[] = [];
    let n = 0;
    try {
      const frame = this.d.refs()?.study.frameOfReferenceUID ?? '';
      for (const b of objs) {
        const r = parseSegmentationObject(b, v);
        if (frame && r.frameOfReferenceUID && r.frameOfReferenceUID !== frame) lines.push(`<span class="warnc">${r.kind} de outro referencial (outro exame?): confirme o alinhamento.</span>`);
        for (const s of r.structures) {
          const id = await this.d.addStructure(s.name, s.voxels, { color: s.color, source: s.source });
          if (id) {
            n++;
            lines.push(`${esc(s.name)} <span class="muted">(${r.kind}${s.rtType ? ' · ' + esc(s.rtType) : ''}, ${s.voxels.length} voxels)</span>`);
          }
        }
        for (const w of r.warnings) lines.push(`<span class="muted">${esc(w)}</span>`);
      }
    } finally {
      this.d.busy(false);
    }
    $('hp-import-report').innerHTML = `${n} estrutura(s) importada(s):<br>${lines.join('<br>')}`;
    if (n) this.d.toast(`${n} estrutura(s) importada(s) de RTSTRUCT/SEG.`, true);
    return n;
  }

  private fail(e: unknown) {
    const m = (e as Error).message;
    this.d.toast(/Failed to fetch|NetworkError|CORS/i.test(m) ? 'Não foi possível contactar o PACS (rede ou CORS). Confirme o URL DICOMweb e que o servidor aceita pedidos desta origem.' : m);
    this.d.busy(false);
  }

  private cfg(): DicomWebConfig {
    const url = ($('hp-url') as HTMLInputElement).value.trim();
    if (!url) throw new Error('Indique o URL DICOMweb do PACS (ex.: https://pacs.hospital/dicom-web).');
    try {
      localStorage.setItem(CFG, JSON.stringify({ url }));
    } catch {
      /* */
    }
    // o token não é guardado
    return { baseUrl: url, auth: ($('hp-auth') as HTMLInputElement).value.trim() || undefined };
  }

  private async search() {
    const c = this.cfg();
    const q = ($('hp-q') as HTMLInputElement).value.trim();
    const kind = ($('hp-qkind') as HTMLSelectElement).value;
    this.d.busy(true, 'A pesquisar no PACS…');
    try {
      const rows = await searchStudies(c, kind === 'id' ? { patientID: q } : kind === 'acc' ? { accession: q } : { patientName: q.includes('*') ? q : `*${q}*` });
      const el = $('hp-results');
      el.innerHTML = rows.length ? '' : '<p class="muted small">Sem resultados.</p>';
      for (const r of rows) {
        const row = document.createElement('div');
        row.className = 'pacs-row';
        row.innerHTML = `<b>${esc(r.patientName || '—')}</b> · ${esc(r.patientID)} · ${esc(r.date)} · ${esc(r.modalities)}<br><span class="muted">${esc(r.description || '')}${r.accession ? ' · acesso ' + esc(r.accession) : ''}</span><div class="series"></div>`;
        row.onclick = async (ev) => {
          if ((ev.target as HTMLElement).closest('.series')) return;
          const box = row.querySelector('.series') as HTMLElement;
          this.d.busy(true, 'A ler as séries…');
          try {
            const ss = await searchSeries(c, r.studyUID);
            box.innerHTML = '';
            for (const s of ss.filter((x) => /CT|MR|PT/.test(x.modality))) {
              const b = document.createElement('button');
              b.className = 'btn';
              b.textContent = `${s.modality} ${s.number ? '#' + s.number : ''} ${s.description} (${s.instances})`;
              b.onclick = () => this.open(c, r.studyUID, s.seriesUID).catch((e) => this.fail(e));
              box.appendChild(b);
            }
            if (!box.children.length) box.innerHTML = '<span class="muted">Sem séries de TAC/RM/PET.</span>';
          } catch (e) {
            this.fail(e);
          } finally {
            this.d.busy(false);
          }
        };
        el.appendChild(row);
      }
    } finally {
      this.d.busy(false);
    }
  }

  private async open(c: DicomWebConfig, study: string, series: string) {
    this.d.busy(true, 'A descarregar do PACS…');
    try {
      const files = await retrieveSeries(c, study, series, (m) => this.d.busy(true, m));
      this.d.busy(false);
      await this.d.openFiles(files);
      this.d.toast(`${files.length} imagens recebidas do PACS.`, true);
    } finally {
      this.d.busy(false);
    }
  }

  private selected(): ExportStructure[] {
    const onlyVisible = ($('hp-visible') as HTMLInputElement).checked;
    return this.d
      .defs()
      .filter((s) => (!onlyVisible || s.visible) && this.d.structVolume(s.id) > 0)
      .map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        rtType: rtTypeFor(s.name, s.critical),
        algorithm: /pincel|manual/i.test(s.source ?? '') ? 'MANUAL' : 'SEMIAUTOMATIC',
      }));
  }

  private ctx() {
    const v = this.d.volume(), st = this.d.structs();
    if (!v || !st) throw new Error('Carregue um exame.');
    const structures = this.selected();
    if (!structures.length) throw new Error('Não há estruturas (visíveis) para exportar.');
    return { volume: v, structs: st, structures, refs: this.d.refs(), seriesDescription: 'SurgiPlan – plano cirúrgico' };
  }

  private warnRefs() {
    if (!this.d.refs()) this.d.toast('Exame sem DICOM de origem (fantoma/NIfTI): o ficheiro terá um novo estudo e doente anónimo.');
  }

  exportSEG() {
    try {
      this.warnRefs();
      const r = buildSEG(this.ctx());
      download(r.bytes, 'surgiplan-seg.dcm', 'application/dicom');
      this.d.toast(`DICOM SEG exportado (${r.frames} cortes).`, true);
    } catch (e) {
      this.fail(e);
    }
  }

  exportRT() {
    try {
      this.warnRefs();
      const r = buildRTSTRUCT(this.ctx());
      download(r.bytes, 'surgiplan-rtstruct.dcm', 'application/dicom');
      this.d.toast(`RTSTRUCT exportado (${r.contours} contornos).`, true);
    } catch (e) {
      this.fail(e);
    }
  }

  private async send() {
    const c = this.cfg();
    const ctx = this.ctx();
    if (!this.d.refs() && !confirm('Este exame não veio do PACS/DICOM: será criado um estudo novo com doente anónimo. Enviar mesmo assim?')) return;
    this.d.busy(true, 'A enviar para o PACS…');
    try {
      const seg = buildSEG(ctx), rt = buildRTSTRUCT(ctx);
      const r = await storeInstances(c, [seg.bytes, rt.bytes], ctx.refs?.study.studyUID || undefined);
      this.d.toast(`PACS: ${r.stored} objeto(s) guardado(s)${r.failed ? `, ${r.failed} recusado(s)` : ''}.`, !r.failed);
    } finally {
      this.d.busy(false);
    }
  }

  /** Relatório para a consulta de grupo / processo clínico (abre numa janela para imprimir em PDF). */
  report() {
    const v = this.d.volume();
    if (!v) return;
    const refs = this.d.refs();
    const viewer = this.d.viewer;
    const shots: string[] = [];
    for (const view of ['anterior', 'lateral-d', 'lateral-e', 'oblíqua'] as const) {
      viewer.setView(view);
      shots.push(viewer.screenshot());
    }
    viewer.setView('oblíqua');
    const html = (id: string) => (document.getElementById(id)?.innerHTML ?? '').trim();
    const defs = this.d.defs().filter((s) => this.d.structVolume(s.id) > 0);
    const st = refs?.study;
    const today = new Date().toLocaleDateString('pt-PT');
    const nonDicom = /não DICOM/.test(v.description);
    const sliceMm = refs ? sliceSpacingFromPositions(refs.instances.map((i) => i.z)) : undefined;
    const acc = accuracy({ workSpacing: v.spacing, pixelMm: refs?.pixelMm, sliceMm, nonDicom });
    const f1 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    const precision = nonDicom
      ? '<p class="warn"><b>Imagens não DICOM:</b> o tamanho e as densidades foram indicados à mão. As distâncias e os volumes são apenas indicativos e não devem ser usados para medições, guias de corte ou placas.</p>'
      : `<table class="meta"><tr><td>Grelha de trabalho</td><td>${v.spacing.map(f1).join(' × ')} mm</td></tr>
<tr><td>Aquisição</td><td>${refs?.pixelMm ? `píxel ${f1(refs.pixelMm)} mm` : 'píxel desconhecido'}${sliceMm ? ` · cortes a cada ${f1(sliceMm)} mm` : ''}</td></tr>
<tr><td>Distâncias</td><td>± ${f1(acc.distanceMm)} mm (≈ 1 voxel efetivo)</td></tr>
<tr><td>Volumes</td><td>incerteza indicada na tabela de estruturas (maior nas estruturas pequenas)</td></tr></table>
<p class="muted">Estimativa geométrica a partir da resolução; não inclui erros de segmentação (limiares, artefactos, contraste), de registo de imagens nem de movimento do doente. Confirmar as medições críticas no PACS.</p>`;
    const sections: [string, string][] = [
      ['Precisão das medições', precision],
      ['Tumor e oncologia', html('on-report')],
      ['Reconstrução', html('rc-report') + html('rc-reach-info')],
      ['Via aérea', html('aw-report')],
      ...(this.d.extraSections?.() ?? []),
    ];
    const doc = `<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>Plano cirúrgico${st?.patientName ? ' – ' + esc(st.patientName.replace(/\^/g, ' ')) : ''}</title>
<style>
body{font:12px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:18mm;}
h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:2px}
table{border-collapse:collapse;width:100%;margin:4px 0}td,th{border-bottom:1px solid #ddd;padding:3px 4px;text-align:left;vertical-align:top}
.meta td:first-child{color:#555;width:30%}.shots{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.shots img{width:100%;height:60mm;object-fit:cover;background:#111;border-radius:4px}
.muted,.m{color:#555}.ok{color:#15803d}.warn,.warnc{color:#b45309}button,input,select,svg{display:none}ol{padding-left:18px}
.disc{margin-top:24px;font-size:10px;color:#666}@media print{.noprint{display:none}h2{break-after:avoid}.shots{break-inside:avoid}}
</style></head><body>
<p class="noprint"><button style="display:inline-block" onclick="print()">Imprimir / guardar PDF</button></p>
<h1>Plano cirúrgico — cabeça e pescoço</h1>
<table class="meta">
<tr><td>Doente</td><td>${esc((st?.patientName || 'anónimo').replace(/\^/g, ' '))} · ID ${esc(st?.patientID || '—')}${st?.patientBirthDate ? ' · nasc. ' + esc(st.patientBirthDate) : ''}${st?.patientSex ? ' · ' + esc(st.patientSex) : ''}</td></tr>
<tr><td>Exame</td><td>${esc(refs?.modality || v.modality)} ${esc(st?.studyDate || '')} ${esc(st?.studyDescription || '')}${st?.accessionNumber ? ' · acesso ' + esc(st.accessionNumber) : ''}</td></tr>
<tr><td>Data do plano</td><td>${today}</td></tr></table>
<h2>Modelo 3D</h2><div class="shots">${shots.map((s) => `<img src="${s}">`).join('')}</div>
<h2>Estruturas</h2><table><tr><th>Estrutura</th><th>Volume</th><th>Incerteza</th><th></th></tr>${defs.map((s) => { const cm3 = this.d.structVolume(s.id); return `<tr><td><span style="color:${s.color}">■</span> ${esc(s.name)}</td><td>${cm3.toLocaleString('pt-PT', { maximumFractionDigits: 2 })} cm³</td><td>${nonDicom ? '—' : `± ${Math.round(volumeUncertainty(cm3 * 1000, acc) * 100)} %`}</td><td>${s.critical ? 'crítica' : ''}</td></tr>`; }).join('')}</table>
${sections.filter(([, h]) => h).map(([t, h]) => `<h2>${t}</h2>${h}`).join('')}
<h2>Registo do plano</h2><ol>${this.d.planLog().map((l) => `<li>${l}</li>`).join('')}</ol>
<p class="disc">Gerado pelo SurgiPlan. Ferramenta de apoio ao planeamento: as medições e segmentações automáticas devem ser verificadas pelo cirurgião e pela imagiologia; não substituem o juízo clínico.</p>
</body></html>`;
    const w = window.open('', '_blank');
    if (w) {
      w.document.write(doc);
      w.document.close();
    } else download(doc, 'plano-cirurgico.html', 'text/html');
  }
}
