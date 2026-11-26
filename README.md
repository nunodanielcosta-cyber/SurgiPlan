# SurgiPlan — planeamento cirúrgico 3D em cabeça e pescoço

Reconstrução 3D do doente a partir de **TAC ou RM (DICOM)**, com segmentação por planos anatómicos
(pele, tecido adiposo, músculo/partes moles, osso, via aérea) e simulação de **incisões**,
**dissecção por planos**, **ressecções** e **reconstrução**.

> ⚠️ Protótipo de investigação. **Não é um dispositivo médico certificado** (MDR/FDA) e não deve
> ser usado para decisões clínicas sem validação. Os dados são processados apenas localmente
> no navegador — nada é enviado para servidores.

| Incisão cervical (paredes por camada) | Ressecção + reconstrução por espelho | Corte sagital (planos) |
|---|---|---|
| ![](docs/incisao.png) | ![](docs/reconstrucao.png) | ![](docs/corte-sagital.png) |

*Imagens obtidas com o fantoma sintético incluído (não é anatomia real).*

## Arranque

```bash
npm install
npm run dev        # abre em http://localhost:5173  (acrescente ?demo para carregar o fantoma)
npm test           # testes unitários (malhas, segmentação, DICOM, ferramentas)
npm run build      # versão estática em dist/ (pode ser alojada em qualquer servidor)
```

## Fluxo de trabalho

1. **Dados de imagem** — "Abrir pasta DICOM" (ou arrastar a pasta para a janela 3D). Lê DICOM não comprimido
   e comprimido (**RLE, JPEG Lossless, JPEG baseline, JPEG-LS, JPEG 2000** — os dois últimos em WebAssembly).
   Qualquer orientação de aquisição (axial, coronal, sagital, gantry tilt) é reamostrada para uma grelha
   isotrópica alinhada com o doente (LPS). Se a pasta tiver várias séries, escolha-a na lista.
2. **Segmentação por planos** — limiares em HU na TAC (corpo/ar −400, gordura −200…−30, osso ≥ 250, pele 2,5 mm).
   Na RM os limiares são estimados automaticamente (Otsu) e devem ser ajustados; o osso cortical não é segmentável
   por limiar em RM.
3. **Camadas anatómicas** — visibilidade, cor, opacidade, volume (cm³) e exportação **STL**. A "Pele" é a superfície
   corporal contínua: nas paredes de incisões e ressecções mostra a cor do tecido exposto.
4. **Estruturas anatómicas** (vasos, nervos, glândulas, tumor…)
   - **Importar NIfTI** (.nii/.nii.gz): uma estrutura por ficheiro (saída por omissão do
     [TotalSegmentator](https://github.com/wasserth/TotalSegmentator), ex. tarefas `headneck_bones_vessels`,
     `head_glands_cavities`, `craniofacial_structures`) ou um mapa multi-etiqueta. Nomes traduzidos e estruturas
     críticas (carótidas, jugulares, nervos, medula…) reconhecidas automaticamente.
   - **Crescimento de região**: clique numa vista 2D dentro da estrutura (ex.: lúmen da carótida com contraste).
   - **Estruturas críticas ⚠**: preservadas na dissecção (os tecidos à volta são removidos e a estrutura fica
     exposta na ferida); alertas de **lesão** e de **margem** (distância < margem de segurança) em cada operação;
     distância à estrutura crítica mais próxima mostrada enquanto se desenha.
5. **Planos de corte** — sagital, coronal e axial.
6. **Simulação cirúrgica**
   - **Incisão**: traçado sobre a pele; profundidade, abertura dos bordos, largura no fundo; pode poupar osso.
   - **Região**: contorno na pele → dissecção por planos (retalho cutâneo, até ao plano ósseo, só osso, composta) ou
     **reconstrução em espelho** do lado contralateral. A região segue a superfície (cada voxel pertence-lhe se o
     ponto de pele mais próximo estiver dentro do contorno).
   - **Retalho local**: avanço unipediculado, rotação e romboide de Limberg desenhados sobre a pele (tamanho,
     proporção, orientação). A pele à volta é simulada como uma rede elástica com as incisões abertas e os bordos
     suturados → pele deformada, animação do movimento e **mapa de tensão** (estiramento %), com métricas
     (tensão nas suturas, p95/p99, encerramento, áreas).
   - **Fíbula**: clique ao longo do contorno mandibular a reconstruir → cadeia ótima de segmentos de fíbula
     (comprimento mínimo, desvio máximo), **ângulos das cunhas de osteotomia** e respetiva rotação à volta do eixo,
     esquema de corte, comprimento a colher; **STL dos segmentos** (posição final, para modelo/pré-moldagem da placa)
     e **STL do guia de corte da fíbula** com fendas para a serra.
   - **Medir**, Desfazer/Refazer (Ctrl+Z / Ctrl+Y), Repor. O registo do plano lista cada operação com métricas.
7. **Vistas 2D** (axial, coronal, sagital) sincronizadas com o modelo 3D, com sobreposição de tecidos e estruturas.

| Estruturas do fantoma | Dissecção cervical com vasos preservados | Retalho romboide (tensão) | Fíbula |
|---|---|---|---|
| ![](docs/estruturas.png) | ![](docs/estruturas-disseccao.png) | ![](docs/retalho-romboide.png) | ![](docs/fibula.png) |

### Validação com dados reais

A leitura DICOM, a reamostragem e a segmentação foram testadas com uma TAC cervical com contraste pública e
anonimizada do [TCIA](https://www.cancerimagingarchive.net/) (série adquirida em orientação coronal, 131 cortes,
convertida para JPEG 2000 para testar os descodificadores). Nota: as séries do TCIA têm a face anonimizada
("Clean Pixel Data"), que aparece como um bloco uniforme sobre a face.

## Arquitetura

```
src/core/dicom.ts         leitura DICOM (dicom-parser) e reamostragem isotrópica LPS
src/core/segmentation.ts  segmentação: maior componente, fecho morfológico, exterior, profundidade, tecidos
src/core/surfaceNets.ts   extração de isosuperfície (Surface Nets) + suavização de Taubin
src/core/meshing.ts       malhas por tecido e superfície corporal colorida por tecido
src/core/codecs.ts        descodificadores DICOM comprimidos (RLE, JPEG, JPEG-LS, JPEG 2000)
src/core/edits.ts         incisão, região (dissecção/ressecção/espelho), seleção por raio, desfazer
src/core/structures.ts    estruturas nomeadas: NIfTI, crescimento de região, distâncias e alertas críticos
src/core/flaps.ts         retalhos locais: desenhos, rede elástica (PBD), suturas, mapa de tensão
src/core/fibula.ts        planeamento de fíbula: cadeia de segmentos, cunhas, guia de corte, STL
src/core/phantom.ts       fantoma sintético de cabeça e pescoço (HU) para demonstração/testes
src/worker/               processamento pesado num Web Worker (UI sempre fluida)
src/viewer/               cena 3D (three.js) e vistas 2D
src/ui/                   ferramentas de retalho local e de fíbula
scripts/                  testes de fumo no browser (Playwright)
tests/                    testes unitários (vitest) e fixtures DICOM comprimidas
```

Todo o processamento é feito sobre um **volume de etiquetas** (um tecido por voxel). As ferramentas
cirúrgicas alteram esse volume (com histórico reversível) e as malhas são regeneradas — isto garante
que um corte expõe sempre os planos reais da imagem do doente.

## Limitações atuais e próximos passos

- **Segmentação automática de estruturas por IA dentro da app**: hoje importa-se o resultado do TotalSegmentator
  (corre em Python/GPU fora do browser). Próximo passo: inferência em ONNX/WebGPU no browser.
- DICOM JPEG Extended 12 bits (1.2.840.10008.1.2.4.51) e multi-frame ainda não suportados; RTSTRUCT / DICOM SEG
  ainda não importados.
- Retalhos locais: modelo elástico 2D no plano tangente (válido para retalhos pequenos em zonas pouco curvas);
  não considera linhas de tensão da pele (RSTL), espessura, descolamento nem perfusão — serve para **comparar
  desenhos**, não para prever necrose. Falta o bilobado, V-Y e retalhos regionais (ex.: cervicofacial).
- Fíbula: secção circular de diâmetro fixo (não usa a TAC da perna); guia sem gravação/numeração; não gera ainda
  guias de corte mandibulares nem placa de reconstrução pré-moldada.
- Planos de corte sem "tampa"; registo/fusão TAC + RM; guardar/abrir planos.
