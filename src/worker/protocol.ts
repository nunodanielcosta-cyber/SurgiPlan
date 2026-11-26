import type { SegParams } from '../core/segmentation';
import type { MeshData } from '../core/surfaceNets';
import type { Volume } from '../core/volume';
import type { SeriesSummary } from '../core/dicom';

export type WorkerRequest =
  | { id: number; type: 'phantom'; spacing: number }
  | { id: number; type: 'dicom'; files: ArrayBuffer[]; maxVoxels: number; seriesUID?: string }
  | { id: number; type: 'segment'; volume: Volume; params: SegParams }
  | {
      id: number;
      type: 'mesh';
      labels: Uint8Array;
      dims: Volume['dims'];
      spacing: Volume['spacing'];
      origin: Volume['origin'];
      ids: number[];
      smoothing: number;
    };

export type WorkerResponse =
  | { id: number; type: 'progress'; message: string }
  | { id: number; type: 'error'; message: string }
  | { id: number; type: 'volume'; volume: Volume; series: SeriesSummary[]; selected: string; warnings: string[] }
  | { id: number; type: 'segmented'; labels: Uint8Array; depth: Uint16Array }
  | { id: number; type: 'meshes'; meshes: { id: number; mesh: MeshData; vertexLabels?: Uint8Array }[] };
