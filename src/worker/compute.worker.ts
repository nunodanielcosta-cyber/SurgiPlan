/// <reference lib="webworker" />
/**
 * Processo de cálculo auxiliar (um por núcleo): recebe pedaços de trabalho do processo principal.
 * Linhas de distância/desfoque em memória partilhada, malhas 3D e leitura de ficheiros DICOM.
 */
import { blurAxis, edtAxis, edtFinish } from '../core/lineOps';
import { meshBody, meshLabel } from '../core/meshing';
import { LABEL_SKIN } from '../core/labels';
import { parseDicomFile, type DicomSlice } from '../core/dicom';
import { configureWasm } from '../core/codecs';
import openjpegWasmUrl from '@cornerstonejs/codec-openjpeg/decodewasm?url';
import charlsWasmUrl from '@cornerstonejs/codec-charls/decodewasm?url';
import type { ComputeTask } from './pool';

configureWasm({ openjpeg: { url: openjpegWasmUrl }, charls: { url: charlsWasmUrl } });
const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (ev: MessageEvent<{ id: number; task: ComputeTask }>) => {
  const { id, task } = ev.data;
  try {
    let result: unknown = null;
    const transfer: Transferable[] = [];
    switch (task.t) {
      case 'edt':
        edtAxis(task.f, task.dims, task.spacing, task.axis, task.from, task.to);
        break;
      case 'edtFinish':
        edtFinish(task.f, task.maxDist, task.from, task.to);
        break;
      case 'blur':
        blurAxis(task.src, task.dst, task.dims, task.kernel, task.axis, task.from, task.to);
        break;
      case 'mesh': {
        const visible = new Set(task.visibleStructs ?? []);
        result = task.ids.map((mid) => {
          if (task.kind === 'tissue' && mid === LABEL_SKIN) {
            const b = meshBody(task.labels, task.dims, task.spacing, task.origin, task.smoothing, task.structs, visible);
            return { id: mid, mesh: b.mesh, vertexLabels: b.vertexLabels };
          }
          return { id: mid, mesh: meshLabel(task.labels, task.dims, task.spacing, task.origin, [mid], task.smoothing, task.tissue) };
        });
        for (const m of result as { mesh: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }; vertexLabels?: Uint8Array }[]) {
          transfer.push(m.mesh.positions.buffer, m.mesh.normals.buffer, m.mesh.indices.buffer);
          if (m.vertexLabels) transfer.push(m.vertexLabels.buffer);
        }
        break;
      }
      case 'parse': {
        const slices: (DicomSlice | null)[] = [];
        let error: string | null = null;
        for (const f of task.files) {
          try {
            const ss = await parseDicomFile(f);
            if (ss.length) slices.push(...ss);
            else slices.push(null);
          } catch (e) {
            error = (e as Error).message;
            slices.push(null);
          }
        }
        result = { slices, error };
        for (const s of slices) if (s) transfer.push(s.pixels.buffer);
        break;
      }
    }
    ctx.postMessage({ id, ok: true, result }, transfer);
  } catch (e) {
    ctx.postMessage({ id, ok: false, error: (e as Error).message });
  }
};
