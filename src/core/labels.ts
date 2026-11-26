/** Tecidos / planos anatómicos segmentados. O id é o valor no volume de labels. */
export interface LabelDef {
  id: number;
  key: string;
  name: string;
  color: string;
  opacity: number;
  visible: boolean;
}

export const LABEL_NONE = 0;
export const LABEL_SKIN = 1;
export const LABEL_FAT = 2;
export const LABEL_SOFT = 3;
export const LABEL_BONE = 4;
export const LABEL_AIR = 5;
export const LABEL_RECON = 6;

export const LABELS: LabelDef[] = [
  { id: LABEL_SKIN, key: 'skin', name: 'Pele / superfície corporal', color: '#e2b199', opacity: 1, visible: true },
  { id: LABEL_FAT, key: 'fat', name: 'Tecido adiposo (subcutâneo / planos)', color: '#efcd62', opacity: 1, visible: true },
  { id: LABEL_SOFT, key: 'soft', name: 'Músculo / partes moles', color: '#b4463e', opacity: 1, visible: true },
  { id: LABEL_BONE, key: 'bone', name: 'Osso', color: '#f0e7d3', opacity: 1, visible: true },
  { id: LABEL_AIR, key: 'air', name: 'Via aérea / seios', color: '#6fa8dc', opacity: 0.75, visible: true },
  { id: LABEL_RECON, key: 'recon', name: 'Reconstrução planeada', color: '#33c3a0', opacity: 1, visible: true },
];

export function labelById(id: number): LabelDef | undefined {
  return LABELS.find((l) => l.id === id);
}
