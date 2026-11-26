#!/usr/bin/env python3
"""Gera src/ai/builtinModels.ts a partir dos manifestos .json criados por export_nnunet_onnx.py."""
import json, re, sys, os

src_dir, out = sys.argv[1], sys.argv[2]
LIC = 'Apache-2.0 (TotalSegmentator, Wasserthal et al.)'
META = {
    'craniofacial_structures': dict(name='Mandíbula, dentes e crânio', region='cabeça',
        description='Mandíbula, dentes superiores e inferiores, crânio, seios maxilares e frontais.', drop=['head']),
    'headneck_bones_vessels': dict(name='Ossos e vasos do pescoço', region='cabeça e pescoço',
        description='Carótidas e jugulares internas, cartilagens tiroide e cricoide, hioide, via aérea laríngea, arcadas zigomáticas, apófises estiloides.'),
    'head_glands_cavities': dict(name='Glândulas e cavidades', region='cabeça',
        description='Parótidas, submandibulares, olhos, cristalinos, nervos óticos, naso/oro/hipofaringe, fossas nasais, canais auditivos, palato.'),
    'head_muscles': dict(name='Músculos da cabeça', region='cabeça',
        description='Masséter, temporal, pterigoides, língua, digástrico.'),
    'headneck_muscles_1': dict(name='Músculos do pescoço (1/2)', region='pescoço', description='Esternocleidomastoideu, constritores da faringe, trapézio, platisma, elevador da escápula.'),
    'headneck_muscles_2': dict(name='Músculos do pescoço (2/2)', region='pescoço', description='Escalenos, esternotiroideu, tiro-hioideu, pré-vertebrais.'),
    'total_organs': dict(name='Tiroide, traqueia e esófago', region='pescoço', description='Do TotalSegmentator geral (1,5 mm).',
        keep=['thyroid_gland', 'trachea', 'esophagus']),
    'total_vertebrae': dict(name='Vértebras cervicais', region='pescoço', description='C1–C7 e T1 (TotalSegmentator geral, 1,5 mm).',
        keep=['vertebrae_C1', 'vertebrae_C2', 'vertebrae_C3', 'vertebrae_C4', 'vertebrae_C5', 'vertebrae_C6', 'vertebrae_C7', 'vertebrae_T1']),
    'total_vessels': dict(name='Grandes vasos cervicotorácicos', region='pescoço',
        description='Carótidas comuns, subclávias, tronco braquiocefálico, troncos venosos, veia cava superior, aorta.',
        keep=['common_carotid_artery_left', 'common_carotid_artery_right', 'subclavian_artery_left', 'subclavian_artery_right',
              'brachiocephalic_trunk', 'brachiocephalic_vein_left', 'brachiocephalic_vein_right', 'superior_vena_cava', 'aorta']),
    'total_bones_cord': dict(name='Clavículas, medula e paravertebrais', region='pescoço',
        description='Clavículas (marco do nível IV/VB), medula espinhal e músculos paravertebrais (reduz falsos positivos de adenopatias no nível V).',
        keep=['clavicula_left', 'clavicula_right', 'spinal_cord', 'autochthon_left', 'autochthon_right']),
    'teeth': dict(name='Dentes e canal alveolar inferior', region='cabeça',
        description='Dentes (agrupados por quadrante), canais alveolares inferiores e incisivos, implantes, coroas, pontes. Treinado em CBCT (ToothFairy3): validar em TAC.',
        license='TotalSegmentator (Apache-2.0); dados ToothFairy3 — ver licença do conjunto de dados'),
}
ORDER = list(META)
models = []
for mid in ORDER:
    p = os.path.join(src_dir, mid + '.json')
    if not os.path.exists(p):
        print('falta', p); continue
    j = json.load(open(p))
    meta = META[mid]
    classes = {int(k): v for k, v in j['classes'].items()}
    keep, rename = None, {}
    if 'keep' in meta:
        keep = [k for k, v in classes.items() if v in meta['keep']]
    if 'drop' in meta:
        keep = [k for k, v in classes.items() if v not in meta['drop']]
    if mid == 'teeth':
        keep = []
        for k, v in classes.items():
            m = re.search(r'_fdi(\d+)$', v)
            if 'pulp' in v or v in ('lower_jawbone', 'upper_jawbone', 'left_maxillary_sinus', 'right_maxillary_sinus', 'pharynx'):
                continue
            if m and len(m.group(1)) == 2:  # dentes FDI 11–48 → quadrante
                rename[k] = f'teeth_q{m.group(1)[0]}'
            keep.append(k)
    models.append(dict(id=mid, name=meta['name'], description=meta['description'], onnx=f'{mid}.onnx', inputName='input', outputName='logits',
                       spacing=j['spacing'], patchSize=j['patchSize'], stepFraction=0.5, mirrorAxes=j.get('mirrorAxes', []),
                       keepClasses=keep, rename=rename or None, region=meta['region'], normalization=j['normalization'], classes=classes,
                       modality=j['modality'], license=meta.get('license', LIC), source=os.path.basename(os.path.dirname(os.path.normpath(j['source']))) or j['source']))
def ts(v):
    return json.dumps(v, ensure_ascii=False)
lines = ['// Gerado por tools/gen_builtin_models.py — não editar à mão.', "import type { ModelManifest } from './manifest';", '',
         'export const GENERATED_MODELS: ModelManifest[] = [']
for m in models:
    m = {k: v for k, v in m.items() if v is not None}
    lines.append('  ' + ts(m) + ',')
lines.append('];')
open(out, 'w').write('\n'.join(lines) + '\n')
print(len(models), 'modelos →', out)
