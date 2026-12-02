/// <reference lib="webworker" />
import { buildVolumeFromSlices, makeSeriesSampler, parseDicomSlice, seriesRefs, summarizeSeries, type DicomSlice, type SeriesSampler } from '../core/dicom';
import { makeModelGrid, sampleToGrid, volumeSampler } from '../ai/preprocess';
import { normalize } from '../ai/sliding';
import { meshBody, meshLabel } from '../core/meshing';
import { LABEL_SKIN } from '../core/labels';
import { makePhantomWithStructures } from '../core/phantom';
import { criticalDistance, readNiftiToGrid } from '../core/structures';
import { segment } from '../core/segmentation';
import { configureWasm } from '../core/codecs';
import openjpegWasmUrl from '@cornerstonejs/codec-openjpeg/decodewasm?url';
import charlsWasmUrl from '@cornerstonejs/codec-charls/decodewasm?url';
import type { WorkerRequest, WorkerResponse } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

// WebAssembly dos codecs JPEG 2000 / JPEG-LS: o Vite copia os .wasm como recursos estáticos
configureWasm({ openjpeg: { url: openjpegWasmUrl }, charls: { url: charlsWasmUrl } });

/** amostrador dos cortes originais da última série carregada (para a IA, sem perda de resolução) */
let seriesSampler: SeriesSampler | null = null;
let seriesSlices: DicomSlice[] | null = null;

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const progress = (message: string) => post({ id: req.id, type: 'progress', message });
  try {
    switch (req.type) {
      case 'phantom': {
        progress('A gerar fantoma de demonstração…');
        seriesSampler = null;
        seriesSlices = null;
        const { volume, structs } = makePhantomWithStructures(req.spacing);
        post({ id: req.id, type: 'volume', volume, series: [], selected: '', warnings: [], structs }, [volume.data.buffer, structs.buffer]);
        break;
      }
      case 'dicom': {
        const slices: DicomSlice[] = [];
        const warnings: string[] = [];
        let compressedError: string | null = null;
        for (let i = 0; i < req.files.length; i++) {
          if (i % 25 === 0) progress(`A ler DICOM… ${i}/${req.files.length}`);
          try {
            const s = await parseDicomSlice(req.files[i]);
            if (s) slices.push(s);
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
        const volume = buildVolumeFromSlices(
          slices.filter((s) => s.seriesUID === selected),
          req.maxVoxels,
          progress,
        );
        post({ id: req.id, type: 'volume', volume, series, selected, warnings, refs: seriesRefs(seriesSlices) ?? undefined }, [volume.data.buffer]);
        break;
      }
      case 'segment': {
        const { labels, depth } = segment(req.volume, req.params, progress);
        post({ id: req.id, type: 'segmented', labels, depth }, [labels.buffer, depth.buffer]);
        break;
      }
      case 'mesh': {
        const visible = new Set(req.visibleStructs ?? []);
        const meshes = req.ids.map((id) => {
          progress(`A gerar malha 3D (${req.kind === 'struct' ? 'estrutura ' : ''}${id})…`);
          if (req.kind === 'tissue' && id === LABEL_SKIN) {
            // a "pele" é a superfície corporal contínua, colorida por tecido (e estruturas expostas)
            const b = meshBody(req.labels, req.dims, req.spacing, req.origin, req.smoothing, req.structs, visible);
            return { id, mesh: b.mesh, vertexLabels: b.vertexLabels };
          }
          return { id, mesh: meshLabel(req.labels, req.dims, req.spacing, req.origin, [id], req.smoothing, req.tissue) };
        });
        const transfer: Transferable[] = [];
        for (const m of meshes) {
          transfer.push(m.mesh.positions.buffer, m.mesh.normals.buffer, m.mesh.indices.buffer);
          if (m.vertexLabels) transfer.push(m.vertexLabels.buffer);
        }
        post({ id: req.id, type: 'meshes', kind: req.kind, meshes }, transfer);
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
