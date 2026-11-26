/**
 * Descrição de um modelo de segmentação (exportado do nnU-Net v2 / TotalSegmentator para ONNX).
 * Convenções nnU-Net: imagem reorientada para RAS canónico e transposta para (z, y, x).
 */
export interface ModelManifest {
  id: string;
  name: string;
  description: string;
  /** ficheiro ONNX (relativo ao manifesto, URL ou nome do ficheiro escolhido pelo utilizador) */
  onnx: string;
  inputName: string;
  outputName: string;
  /** espaçamento alvo (mm) na ordem (z, y, x) */
  spacing: [number, number, number];
  /** tamanho do patch (z, y, x) */
  patchSize: [number, number, number];
  /** fração do patch entre janelas consecutivas (nnU-Net: 0,5) */
  stepFraction: number;
  normalization:
    | { type: 'ct'; clip: [number, number]; mean: number; std: number }
    | { type: 'zscore' };
  /** valor da etiqueta → nome (convenção TotalSegmentator) */
  classes: Record<number, string>;
  modality: 'CT' | 'MR';
  license: string;
  source: string;
}

/** Modelos de cabeça e pescoço suportados (o ficheiro ONNX é gerado com tools/export_nnunet_onnx.py). */
export const BUILTIN_MODELS: ModelManifest[] = [
  {
    id: 'headneck_bones_vessels',
    name: 'TotalSegmentator · cabeça e pescoço: ossos e vasos',
    description: 'Carótidas internas, jugulares internas, cartilagens tiroide/cricoide, hioide, via aérea laríngea, arcadas zigomáticas e apófises estiloides.',
    onnx: 'headneck_bones_vessels.onnx',
    inputName: 'input',
    outputName: 'logits',
    spacing: [1.0, 0.75, 0.75],
    patchSize: [96, 160, 160],
    stepFraction: 0.5,
    normalization: { type: 'ct', clip: [-1021, 1901], mean: 380.5330101935257, std: 628.3289942901748 },
    classes: {
      1: 'larynx_air', 2: 'thyroid_cartilage', 3: 'hyoid', 4: 'cricoid_cartilage',
      5: 'zygomatic_arch_right', 6: 'zygomatic_arch_left', 7: 'styloid_process_right', 8: 'styloid_process_left',
      9: 'internal_carotid_artery_right', 10: 'internal_carotid_artery_left',
      11: 'internal_jugular_vein_right', 12: 'internal_jugular_vein_left',
    },
    modality: 'CT',
    license: 'Apache-2.0 (TotalSegmentator, Wasserthal et al.)',
    source: 'TotalSegmentator v2 · Dataset776_headneck_bones_vessels_492subj',
  },
];
