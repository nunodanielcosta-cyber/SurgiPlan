/// <reference lib="webworker" />
import { registerDeformable, resampleDeformed } from '../core/deformable';
import { analyzeLegCT } from '../core/fibulaCT';
import { buildVolumeFromSlices, makeSeriesSampler, parseDicomFile, seriesRefs, summarizeSeries, type DicomSlice, type SeriesSampler } from '../core/dicom';
import { makeModelGrid, sampleToGrid, volumeSampler } from '../ai/preprocess';
import { normalize } from '../ai/sliding';
import { meshBody, meshLabel } from '../core/meshing';
import { RefineCache, contrastIso, refineToIso, subdivideCurved } from '../core/meshRefine';
import type { MeshData } from '../core/surfaceNets';
import { LABEL_SKIN } from '../core/labels';
import { makePhantomWithStructures } from '../core/phantom';
import { criticalDistance, readNiftiToGrid } from '../core/structures';
import { runSegOpSync, segmentAsync } from '../core/segmentation';
import { ComputePool } from './pool';
import { configureWasm } from '../core/codecs';
import openjpegWasmUrl from '@cornerstonejs/codec-openjpeg/decodewasm?url';
import charlsWasmUrl from '@cornerstonejs/codec-charls/decodewasm?url';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { initialParams, paramsToTransform, registerRigid, resampleToGrid, suvFactor } from '../core/fusion';
import { doseToGrid, isRTDose, parseRTDose, type RTDose } from '../core/rtdose';
import type { Volume } from '../core/volume';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

// WebAssembly dos codecs JPEG 2000 / JPEG-LS: o Vite copia os .wasm como recursos estáticos
configureWasm({ openjpeg: { url: openjpegWasmUrl }, charls: { url: charlsWasmUrl } });

/** amostrador dos cortes originais da última série carregada (para a IA, sem perda de resolução) */
let seriesSampler: SeriesSampler | null = null;
let seriesSlices: DicomSlice[] | null = null;
/** série secundária (fusão) e doses importadas */
let secVol: Volume | null = null;
/** TAC pós-operatória (controlo de qualidade), independente da 2.ª série da fusão */
let postVol: Volume | null = null;
/** intensidades do volume atual, para o detalhe sub-voxel das malhas (enviadas uma vez por volume) */
let huCache: { key: number; data: Float32Array } | null = null;
/** amostrador bilinear dos cortes originais (resolução nativa), para o detalhe sub-voxel */
let nativeSampler: SeriesSampler | null = null;
/** memória da procura sub-voxel por malha e nível de subdivisão (válida para a mesma imagem e o mesmo limiar) */
const refineCaches = new Map<string, { sig: string; c: RefineCache }>();
const refineCache = (name: string, sig: string) => {
  let e = refineCaches.get(name);
  if (!e || e.sig !== sig) refineCaches.set(name, (e = { sig, c: new RefineCache() }));
  return e.c;
};
/** campo do registo deformável da 2.ª série (fusão) */
let secField: import('../core/deformable').DeformField | null = null;
let doses: RTDose[] = [];

/** processos de cálculo auxiliares (um por núcleo, menos este) */
let threads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
let pool: ComputePool | null = null;
function getPool(): ComputePool | null {
  if (threads < 2 || typeof Worker === 'undefined') return null;
  if (!pool) pool = new ComputePool(threads);
  return pool;
}

function rangeOf(d: Float32Array): { lo: number; hi: number; max: number } {
  const s: number[] = [];
  let max = -Infinity;
  for (let i = 0; i < d.length; i++) if (d[i] > max) max = d[i];
  for (let i = 0; i < d.length; i += 13) s.push(d[i]);
  s.sort((a, b) => a - b);
  return { lo: s[Math.floor(s.length * 0.01)] ?? 0, hi: s[Math.floor(s.length * 0.995)] ?? 1, max };
}

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const progress = (message: string) => post({ id: req.id, type: 'progress', message });
  try {
    switch (req.type) {
      case 'config': {
        if (req.threads > 0 && req.threads !== threads) {
          threads = Math.max(1, Math.min(8, req.threads));
          pool?.terminate();
          pool = null;
        }
        const p = getPool();
        post({ id: req.id, type: 'config', threads: p ? p.size : 1, shared: !!p?.shared });
        break;
      }
      case 'phantom': {
        progress('A gerar fantoma de demonstração…');
        seriesSampler = null;
        nativeSampler = null;
        refineCaches.clear();
        seriesSlices = null;
        const { volume, structs } = makePhantomWithStructures(req.spacing);
        post({ id: req.id, type: 'volume', volume, series: [], selected: '', warnings: [], structs }, [volume.data.buffer, structs.buffer]);
        break;
      }
      case 'dicom': {
        const slices: DicomSlice[] = [];
        const warnings: string[] = [];
        let compressedError: string | null = null;
        const p = getPool();
        if (p && req.files.length >= 16) {
          // leitura e descompressão repartidas pelos núcleos
          const r = await p.parse(req.files, (done) => progress(`A ler DICOM… ${done}/${req.files.length}`));
          for (const s of r.slices) if (s) slices.push(s);
          compressedError = r.error;
        } else
          for (let i = 0; i < req.files.length; i++) {
            if (i % 25 === 0) progress(`A ler DICOM… ${i}/${req.files.length}`);
            try {
              slices.push(...(await parseDicomFile(req.files[i])));
            } catch (e) {
              compressedError = (e as Error).message;
            }
          }
        if (!slices.length) throw new Error(compressedError ?? 'Nenhuma imagem DICOM válida encontrada.');
        if (compressedError) warnings.push(`Alguns ficheiros foram ignorados: ${compressedError}`);
        const series = summarizeSeries(slices);
        const selected = req.seriesUID && series.some((s) => s.uid === req.seriesUID) ? req.seriesUID : series[0].uid;
        seriesSlices = slices.filter((s) => s.seriesUID === selected);
        seriesSampler = null;
        nativeSampler = null;
        refineCaches.clear();
        const volume = buildVolumeFromSlices(
          slices.filter((s) => s.seriesUID === selected),
          req.maxVoxels,
          progress,
        );
        post({ id: req.id, type: 'volume', volume, series, selected, warnings, refs: seriesRefs(seriesSlices) ?? undefined }, [volume.data.buffer]);
        break;
      }
      case 'segment': {
        const p = getPool();
        const vol = req.volume;
        const { labels, depth } = await segmentAsync(vol, req.params, progress, async (o) => {
          if (p?.shared) return o.op === 'blur' ? p.blur(o.data, vol.dims, o.sigma) : p.distance(o.seed, vol.dims, vol.spacing, o.maxDist);
          return runSegOpSync(o, vol);
        });
        post({ id: req.id, type: 'segmented', labels, depth }, [labels.buffer, depth.buffer]);
        break;
      }
      case 'mesh': {
        const p = getPool();
        if (req.refine?.hu) huCache = { key: req.refine.key, data: req.refine.hu };
        let meshes: { id: number; mesh: MeshData; vertexLabels?: Uint8Array; subvox?: { iso: number; native?: boolean; added?: number; reused?: number; moved: number; total: number; meanShiftMm: number } }[];
        if (p && req.ids.length > 1) {
          progress(`A gerar ${req.ids.length} malhas 3D em ${Math.min(p.size, req.ids.length)} núcleos…`);
          const { id: _id, type: _t, ids, refine: _r, ...base } = req;
          meshes = await p.meshes(base, ids, req.kind === 'tissue' ? [LABEL_SKIN] : []);
        } else {
          const visible = new Set(req.visibleStructs ?? []);
          meshes = req.ids.map((id) => {
            progress(`A gerar malha 3D (${req.kind === 'struct' ? 'estrutura ' : ''}${id})…`);
            if (req.kind === 'tissue' && id === LABEL_SKIN) {
              // a "pele" é a superfície corporal contínua, colorida por tecido (e estruturas expostas)
              const b = meshBody(req.labels, req.dims, req.spacing, req.origin, req.smoothing, req.structs, visible);
              return { id, mesh: b.mesh, vertexLabels: b.vertexLabels };
            }
            return { id, mesh: meshLabel(req.labels, req.dims, req.spacing, req.origin, [id], req.smoothing, req.tissue) };
          });
        }
        // detalhe sub-voxel (no processo de malhas, não bloqueia a interface)
        const R = req.refine;
        const hu = R && huCache?.key === R.key ? huCache.data : null;
        if (R && hu)
          for (const m of meshes) {
            const iso = R.iso?.[m.id] ?? (R.auto?.includes(m.id) ? contrastIso(hu, req.labels, req.dims, m.id) : null);
            if (iso === null || iso === undefined || !m.mesh.positions.length) continue;
            progress('A ajustar o detalhe sub-voxel…');
            // resolução nativa: os cortes originais, se o volume de trabalho for mais grosseiro
            if (seriesSlices && !nativeSampler) nativeSampler = makeSeriesSampler(seriesSlices);
            const natMm = nativeSampler ? Math.max(nativeSampler.native, Math.min(nativeSampler.sliceSpacing, 3 * nativeSampler.native)) : Infinity;
            const useNat = !!nativeSampler && Math.min(nativeSampler.native, nativeSampler.sliceSpacing) < 0.8 * Math.min(...req.spacing);
            const grid = { data: hu, dims: req.dims, spacing: req.spacing, origin: req.origin };
            const ro = useNat ? { iso, sample: nativeSampler!.sample, stepMm: Math.max(0.15, Math.min(natMm, Math.min(...req.spacing)) / 4) } : { iso };
            const sig = `${R.key}|${iso}|${useNat}|${req.dims}|${req.spacing}|${req.origin}`, base = `${req.kind}:${m.id}`;
            let r = refineToIso(m.mesh, grid, { ...ro, cache: refineCache(`${base}:0`, sig) });
            let reused = r.stats.reused ?? 0, searched = r.stats.total;
            // mais vértices onde a superfície curva (2 níveis); no corpo as cores por vértice são propagadas
            let added = 0;
            for (const [lvl, ang] of [[1, 25], [2, 15]]) {
              const sd = subdivideCurved(r.mesh, { minEdgeMm: 0.6 * Math.min(...req.spacing), minAngleDeg: ang, maxNewFrac: 0.25, vertexLabels: m.vertexLabels });
              if (!sd.added) break;
              added += sd.added;
              if (m.vertexLabels) m.vertexLabels = sd.vertexLabels;
              r = refineToIso(sd.mesh, grid, { ...ro, cache: refineCache(`${base}:${lvl}`, sig) });
              reused += r.stats.reused ?? 0;
              searched += r.stats.total;
            }
            m.mesh = r.mesh;
            m.subvox = { iso, native: useNat, added, ...r.stats, reused: searched ? reused / searched : 0 };
          }
        const transfer: Transferable[] = [];
        for (const m of meshes) {
          transfer.push(m.mesh.positions.buffer, m.mesh.normals.buffer, m.mesh.indices.buffer);
          if (m.vertexLabels) transfer.push(m.vertexLabels.buffer);
        }
        post({ id: req.id, type: 'meshes', kind: req.kind, meshes, refined: !R || !!hu }, transfer);
        break;
      }
      case 'nifti': {
        const structs = req.structs;
        const added: { id: number; rawName: string; voxels: number }[] = [];
        const skipped: string[] = [];
        let next = req.nextId;
        for (let f = 0; f < req.files.length; f++) {
          const file = req.files[f];
          progress(`A importar ${file.name} (${f + 1}/${req.files.length})…`);
          let r;
          try {
            r = readNiftiToGrid(file.data, req);
          } catch (e) {
            skipped.push(`${file.name}: ${(e as Error).message}`);
            continue;
          }
          if (r.maxLabel === 0) continue; // máscara vazia nesta região
          const values = r.maxLabel === 1 ? [1] : [...new Set(r.values)].filter((v) => v > 0).sort((a, b) => a - b);
          for (const v of values) {
            if (next > req.maxStructures) {
              skipped.push(`${file.name}: limite de estruturas atingido`);
              break;
            }
            let count = 0;
            for (let i = 0; i < structs.length; i++)
              if (r.values[i] === v) {
                structs[i] = next;
                count++;
              }
            if (!count) continue;
            added.push({ id: next, rawName: values.length > 1 ? `${file.name} #${v}` : file.name, voxels: count });
            next++;
          }
        }
        post({ id: req.id, type: 'nifti', structs, added, skipped }, [structs.buffer]);
        break;
      }
      case 'aiInput': {
        const grid = makeModelGrid(req.lo, req.hi, req.spacingZYX);
        let sample: (x: number, y: number, z: number) => number;
        if (seriesSlices && !seriesSampler) {
          // como o nnU-Net: B-spline cúbica no plano; vizinho mais próximo entre cortes se anisotrópico (> 3×)
          const probe = makeSeriesSampler(seriesSlices);
          seriesSampler = makeSeriesSampler(seriesSlices, { cubicInPlane: true, nearestBetweenSlices: probe.sliceSpacing / probe.native > 3 });
        }
        if (seriesSampler) sample = seriesSampler.sample;
        else if (req.fallback) sample = volumeSampler(req.fallback, req.fallback.modality === 'CT' ? -1024 : 0);
        else throw new Error('Sem imagem disponível.');
        const input = sampleToGrid(grid, sample, (f) => progress(`A preparar a imagem para a IA… ${Math.round(f * 100)}%`));
        normalize(input, req.normalization);
        post({ id: req.id, type: 'aiInput', input, grid, fromOriginal: !!seriesSampler }, [input.buffer]);
        break;
      }
      case 'secondary': {
        const slices: DicomSlice[] = [];
        const warnings: string[] = [];
        const newDoses: RTDose[] = [];
        for (let i = 0; i < req.files.length; i++) {
          if (i % 25 === 0) progress(`A ler a 2.ª série… ${i}/${req.files.length}`);
          const f = req.files[i];
          try {
            if (isRTDose(f)) {
              newDoses.push(parseRTDose(f));
              continue;
            }
            for (const s of await parseDicomFile(f)) if (s.seriesUID !== req.excludeSeries) slices.push(s);
          } catch (e) {
            warnings.push((e as Error).message);
          }
        }
        // só RTDOSE (sem imagens): acrescenta aos cursos já carregados, para os poder somar
        if (newDoses.length && req.slot !== 'postop') doses = slices.length ? newDoses : [...doses, ...newDoses];
        const series = summarizeSeries(slices);
        let info = null;
        let selected = '';
        if (series.length) {
          selected = req.seriesUID && series.some((s) => s.uid === req.seriesUID) ? req.seriesUID : series[0].uid;
          const sel = slices.filter((s) => s.seriesUID === selected);
          const vol = buildVolumeFromSlices(sel, req.maxVoxels, progress);
          let suv = false, suvNote = '';
          const pet = sel[0].pet;
          if (pet) {
            const f = suvFactor(pet);
            if (f) {
              for (let i = 0; i < vol.data.length; i++) vol.data[i] *= f;
              suv = true;
              suvNote = `SUV (peso ${pet.weightKg} kg, ${(pet.injectedBq / 1e6).toFixed(0)} MBq)`;
            } else suvNote = `Sem dados para SUV (unidades ${pet.units || '?'}): valores em bruto`;
          }
          if (req.slot === 'postop') postVol = vol;
          else {
            secVol = vol;
            secField = null;
          }
          info = {
            modality: sel[0].modality, description: sel[0].seriesDescription, frameOfReferenceUID: sel[0].ref?.frameOfReferenceUID ?? '',
            dims: vol.dims, spacing: vol.spacing, suv, suvNote,
          };
        } else if (!newDoses.length || req.slot === 'postop') throw new Error(warnings[0] ?? 'Nenhuma imagem ou RTDOSE encontrado (a série principal é ignorada).');
        post({
          id: req.id, type: 'secondary', series, selected, info, warnings: [...new Set(warnings)].slice(0, 3),
          doses: doses.map((d, index) => ({ index, description: d.description, frameOfReferenceUID: d.frameOfReferenceUID, maxDose: d.maxDose, units: d.units, type: d.type, summation: d.summation, dims: [d.cols, d.rows, d.frames] })),
        });
        break;
      }
      case 'leg': {
        const slices: DicomSlice[] = [];
        for (let i = 0; i < req.files.length; i++) {
          if (i % 25 === 0) progress(`A ler a TAC da perna… ${i}/${req.files.length}`);
          try {
            for (const s of await parseDicomFile(req.files[i])) if (s.seriesUID !== req.excludeSeries && s.modality === 'CT') slices.push(s);
          } catch {
            /* ficheiro não DICOM */
          }
        }
        const series = summarizeSeries(slices);
        if (!series.length) throw new Error('Não encontrei uma TAC nesta pasta.');
        // a série com mais cortes (normalmente a axial fina)
        const best = series.slice().sort((a, b) => b.count - a.count)[0];
        const sel = slices.filter((s) => s.seriesUID === best.uid);
        const vol = buildVolumeFromSlices(sel, 24e6, progress);
        progress('A medir o perónio e a procurar perfurantes…');
        const result = analyzeLegCT(vol, { side: req.side });
        post({ id: req.id, type: 'leg', result, description: sel[0].seriesDescription });
        break;
      }
      case 'register': {
        const sv = req.slot === 'postop' ? postVol : secVol;
        if (!sv) throw new Error('Carregue primeiro a 2.ª série.');
        const r = registerRigid(req.primary, sv, req.autoInit ? initialParams(req.primary, sv, false) : req.init, progress);
        post({ id: req.id, type: 'registered', params: r.params, nmi: r.nmi, nmiStart: r.nmiStart });
        break;
      }
      case 'resample': {
        const sv = req.slot === 'postop' ? postVol : secVol;
        if (!sv) throw new Error('Sem 2.ª série.');
        progress('A reamostrar a 2.ª série…');
        const T = paramsToTransform(req.params, req.center);
        const data = req.deformable && secField && req.slot !== 'postop' ? resampleDeformed(sv, req, T, secField) : resampleToGrid(sv, req, T);
        post({ id: req.id, type: 'resampled', data, ...rangeOf(data) }, [data.buffer]);
        break;
      }
      case 'deform': {
        if (!secVol) throw new Error('Carregue primeiro a 2.ª série.');
        const r = registerDeformable(req.primary, secVol, paramsToTransform(req.params, req.center), { progress });
        secField = r.field;
        post({ id: req.id, type: 'deformed', simBefore: r.simBefore, simAfter: r.simAfter, maxDispMm: r.maxDispMm, meanDispMm: r.meanDispMm });
        break;
      }
      case 'doseGrid': {
        const d = doses[req.index];
        if (!d) throw new Error('Dose não encontrada.');
        progress('A reamostrar a dose…');
        const data = doseToGrid(d, req, req.params && req.center ? paramsToTransform(req.params, req.center) : undefined);
        post({ id: req.id, type: 'resampled', data, ...rangeOf(data) }, [data.buffer]);
        break;
      }
      case 'critdist': {
        progress('A calcular distâncias às estruturas críticas…');
        const { dist, nearest } = criticalDistance(req.structs, new Set(req.critical), req.dims, req.spacing, req.maxMm);
        post({ id: req.id, type: 'critdist', dist, nearest }, [dist.buffer, nearest.buffer]);
        break;
      }
    }
  } catch (e) {
    post({ id: req.id, type: 'error', message: (e as Error).message ?? String(e) });
  }
};
