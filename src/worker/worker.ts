/// <reference lib="webworker" />
import { buildVolumeFromSlices, parseDicomSlice, summarizeSeries, type DicomSlice } from '../core/dicom';
import { meshBody, meshLabel } from '../core/meshing';
import { LABEL_SKIN } from '../core/labels';
import { makePhantom } from '../core/phantom';
import { segment } from '../core/segmentation';
import type { WorkerRequest, WorkerResponse } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const progress = (message: string) => post({ id: req.id, type: 'progress', message });
  try {
    switch (req.type) {
      case 'phantom': {
        progress('A gerar fantoma de demonstração…');
        const volume = makePhantom(req.spacing);
        post({ id: req.id, type: 'volume', volume, series: [], selected: '', warnings: [] }, [volume.data.buffer]);
        break;
      }
      case 'dicom': {
        const slices: DicomSlice[] = [];
        const warnings: string[] = [];
        let compressedError: string | null = null;
        req.files.forEach((buf, i) => {
          if (i % 25 === 0) progress(`A ler DICOM… ${i}/${req.files.length}`);
          try {
            const s = parseDicomSlice(buf);
            if (s) slices.push(s);
          } catch (e) {
            compressedError = (e as Error).message;
          }
        });
        if (!slices.length) throw new Error(compressedError ?? 'Nenhuma imagem DICOM válida encontrada.');
        if (compressedError) warnings.push(`Alguns ficheiros foram ignorados: ${compressedError}`);
        const series = summarizeSeries(slices);
        const selected = req.seriesUID && series.some((s) => s.uid === req.seriesUID) ? req.seriesUID : series[0].uid;
        const volume = buildVolumeFromSlices(
          slices.filter((s) => s.seriesUID === selected),
          req.maxVoxels,
          progress,
        );
        post({ id: req.id, type: 'volume', volume, series, selected, warnings }, [volume.data.buffer]);
        break;
      }
      case 'segment': {
        const { labels, depth } = segment(req.volume, req.params, progress);
        post({ id: req.id, type: 'segmented', labels, depth }, [labels.buffer, depth.buffer]);
        break;
      }
      case 'mesh': {
        const meshes = req.ids.map((id) => {
          progress(`A gerar malha 3D (${id})…`);
          if (id === LABEL_SKIN) {
            // a "pele" é a superfície corporal contínua, colorida por tecido
            const b = meshBody(req.labels, req.dims, req.spacing, req.origin, req.smoothing);
            return { id, mesh: b.mesh, vertexLabels: b.vertexLabels };
          }
          return { id, mesh: meshLabel(req.labels, req.dims, req.spacing, req.origin, [id], req.smoothing) };
        });
        const transfer: Transferable[] = [];
        for (const m of meshes) {
          transfer.push(m.mesh.positions.buffer, m.mesh.normals.buffer, m.mesh.indices.buffer);
          if (m.vertexLabels) transfer.push(m.vertexLabels.buffer);
        }
        post({ id: req.id, type: 'meshes', meshes }, transfer);
        break;
      }
    }
  } catch (e) {
    post({ id: req.id, type: 'error', message: (e as Error).message ?? String(e) });
  }
};
