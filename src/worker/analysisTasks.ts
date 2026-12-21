/**
 * Análises pesadas que percorrem o volume inteiro, executáveis num processo em segundo plano
 * (analysis.worker.ts) ou, sem workers, no processo principal. Cada tarefa recebe o contexto do
 * exame e argumentos simples (clonáveis) e devolve um resultado clonável.
 */
import { salvageAnalysis } from '../core/salvage';
import { maxillectomyFromDiffs } from '../core/maxillectomy';
import { maxillaGuide } from '../core/maxillaGuide';
import { crestHeight, fibulaImplants } from '../core/fibulaImplants';
import { neckPlannedVsActual } from '../core/neckPostop';
import { adjuvantCTV } from '../core/rtAdjuvant';
import { levelKeys, type NeckSidePlan } from '../core/neckPlan';
import { neckLevels } from '../core/oncology';
import { meshLabel } from '../core/meshing';
import { simulateThyroidectomy, simulateTracheostomy, type CentralNeck, type ThyroidExtent, type TracheostomyLevel } from '../core/neckProcedures';
import { idsMatching, voxelsOf, type RegionInput } from '../core/hnCommon';
import type { Diff } from '../core/edits';
import { buildNeckModel, type LandmarkKey, type NeckModel } from '../core/neckAtlas';
import { fascialSpaces, modelNeckLevels, removedMask, structuresAtRisk } from '../core/neckModelPlus';
import type { Vec3, Volume } from '../core/volume';

export interface AnalysisContext {
  vol: Volume;
  labels: Uint8Array;
  structs: Uint8Array | null;
  depth: Uint16Array | null;
  names: Map<number, string>;
  midX: number;
  /** TAC pós-operatória no espaço da pré (opcional) */
  post?: Float32Array | null;
}

const region = (c: AnalysisContext): RegionInput => ({ vol: c.vol, labels: c.labels, structs: c.structs, names: c.names, midX: c.midX });

function levels(c: AnalysisContext): Map<string, number[]> {
  if (!c.depth || !c.structs) throw new Error('Os níveis cervicais precisam das estruturas da IA (hioide, vasos, ECM).');
  return neckLevels(c.vol, c.labels, c.structs, c.depth, c.names, c.midX) as Map<string, number[]>;
}

function otherSide(neck: NeckSidePlan[]): NeckSidePlan[] {
  const sides = new Set(neck.filter((s) => s.levels.length).map((s) => s.side));
  return (['dta.', 'esq.'] as const).filter((s) => !sides.has(s)).map((side) => ({ side, role: 'contralateral', dissection: 'nenhum', levels: ['II', 'III', 'IV'], risk: {} }) as unknown as NeckSidePlan);
}

/** malha de uma lista de voxels (a malha só percorre a caixa envolvente) */
function voxMesh(v: Volume, vox: number[], smoothing: number) {
  if (!vox.length) return null;
  const m = new Uint8Array(v.dims[0] * v.dims[1] * v.dims[2]);
  for (const i of vox) m[i] = 1;
  return meshLabel(m, v.dims, v.spacing, v.origin, [1], smoothing);
}

export const ANALYSIS_TASKS = {
  salvage: (c: AnalysisContext, a: { previousMl: number | null; intervalDays: number | null; priorRT: boolean }) => salvageAnalysis(region(c), a),

  maxillectomy: (c: AnalysisContext, a: { diffs: Diff[]; exenteration: boolean }) => maxillectomyFromDiffs(region(c), a.diffs, { exenteration: a.exenteration }),

  maxillaGuide: (c: AnalysisContext, a: { diffs: Diff[]; thicknessMm?: number; extentMm?: number }) => {
    const r = maxillaGuide(region(c), a.diffs, a);
    return { ...r, guideMesh: voxMesh(c.vol, r.guide, 1), obturatorMesh: voxMesh(c.vol, r.obturator, 2) };
  },

  neckLevels: (c: AnalysisContext) => levels(c),

  thyroidectomy: (c: AnalysisContext, a: { extent: ThyroidExtent; central: CentralNeck }) => simulateThyroidectomy(region(c), a),

  tracheostomy: (c: AnalysisContext, a: { level: TracheostomyLevel; technique: 'cirúrgica' | 'percutânea' }) => simulateTracheostomy(region(c), a),

  ctv: (c: AnalysisContext, a: { bed: number[]; highRisk: number[]; neck: NeckSidePlan[]; contralateral: boolean; pn: ('dta.' | 'esq.')[]; ene: boolean; margin: boolean }) => {
    let lv = new Map<string, number[]>();
    try {
      lv = levels(c);
    } catch (e) {
      if (!a.bed.length) throw e;
    }
    const keys = [...lv.keys()];
    const dissected = levelKeys(a.neck, keys);
    const elective = a.contralateral ? levelKeys(otherSide(a.neck), keys).filter((k) => !dissected.includes(k)) : [];
    const r = adjuvantCTV({ grid: c.vol, labels: c.labels, bed: a.bed, highRisk: a.highRisk, levels: lv, dissected, elective, pnPositive: a.pn, ene: a.ene, closeOrPositiveMargin: a.margin });
    return { ...r, dissected, elective };
  },

  neckPostop: (c: AnalysisContext, a: { neck: NeckSidePlan[] }) => {
    if (!c.post) throw new Error('Abra primeiro a TAC pós-operatória no cartão «Plano vs TAC pós-operatória».');
    const lv = levels(c);
    const planned = levelKeys(a.neck, [...lv.keys()]);
    const structures = [...idsMatching(c.names, /jugular|ecm|esternocleido|submandibular/i)].map((id) => ({ name: c.names.get(id)!, voxels: voxelsOf(c.structs, new Set([id])) }));
    return neckPlannedVsActual({ grid: c.vol, pre: c.vol.data, post: c.post, levels: lv, planned, structures });
  },

  /** modelo anatómico do pescoço (sem a função de deformação, que não é clonável) */
  neckModel: (c: AnalysisContext, a: { manual: Partial<Record<LandmarkKey, Vec3>>; tumorDisplaces: boolean; nonRecurrentRight: boolean | 'auto' }): NeckModel => {
    const m = buildNeckModel({ vol: c.vol, labels: c.labels, structs: c.structs, names: c.names, midX: c.midX, hu: c.vol.data, ...a });
    delete m.warp;
    return m;
  },

  modelLevels: (c: AnalysisContext, a: { model: Pick<NeckModel, 'structures'> }) => {
    if (!c.depth) throw new Error('Falta a segmentação dos tecidos.');
    const { levels, fromModel } = modelNeckLevels(a.model, c.vol, c.labels, c.structs, c.depth, c.names, c.midX);
    const ml = (c.vol.spacing[0] * c.vol.spacing[1] * c.vol.spacing[2]) / 1000;
    const out = [...levels].map(([key, vox]) => ({ key, vox, ml: vox.length * ml, mesh: voxMesh(c.vol, vox, 2) }));
    return { levels: out, fromModel };
  },

  modelSpaces: (c: AnalysisContext, a: { model: Pick<NeckModel, 'structures' | 'landmarks'> }) => fascialSpaces(a.model, c.vol, c.labels, c.structs, c.names, c.midX),

  modelRisk: (c: AnalysisContext, a: { model: Pick<NeckModel, 'structures'>; diffs: Diff[]; marginMm: number }) => structuresAtRisk(a.model, c.vol, removedMask(c.labels.length, a.diffs), a.marginMm),

  fibulaImplants: (c: AnalysisContext, a: { joints: Vec3[]; radiusMm: number }) => {
    const ids = c.structs ? idsMatching(c.names, /mand[ií]bula|maxila/i) : new Set<number>();
    return fibulaImplants(a.joints, a.radiusMm, crestHeight(c.vol, c.structs, ids));
  },
};

export type AnalysisTasks = typeof ANALYSIS_TASKS;
export type AnalysisName = keyof AnalysisTasks;
export type AnalysisArgs<K extends AnalysisName> = Parameters<AnalysisTasks[K]>[1];
export type AnalysisResult<K extends AnalysisName> = ReturnType<AnalysisTasks[K]>;
