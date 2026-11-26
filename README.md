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

1. **Dados de imagem** — "Abrir pasta DICOM" (ou arrastar a pasta para a janela 3D). Se a pasta tiver
   várias séries, escolha-a na lista. Qualquer orientação de aquisição (axial, coronal, sagital,
   gantry tilt) é reamostrada para uma grelha isotrópica alinhada com o doente (LPS).
   "Resolução de trabalho" controla o compromisso detalhe/velocidade.
2. **Segmentação por planos** — limiares em HU na TAC (corpo/ar −400, gordura −200…−30, osso ≥ 250,
   pele 2,5 mm). Na RM os limiares são estimados automaticamente (Otsu) e devem ser ajustados; o osso
   cortical não é segmentável por limiar em RM.
3. **Camadas anatómicas** — visibilidade, cor, opacidade, volume (cm³) e exportação **STL** por camada
   (impressão 3D, guias de corte). A "Pele" é a superfície corporal contínua: nas paredes de incisões e
   ressecções mostra a cor do tecido exposto (pele → gordura → músculo → osso).
4. **Planos de corte** — sagital, coronal e axial, para ver os planos anatómicos em profundidade.
5. **Simulação cirúrgica**
   - **Incisão**: clique sobre a pele para desenhar o traçado (o traçado segue a superfície). Parâmetros:
     profundidade, abertura à pele (afastamento dos bordos) e largura no fundo; opção de não cortar osso.
     Mostra o comprimento da incisão.
   - **Região**: contorne uma área na superfície e escolha os tecidos e a profundidade:
     *retalho cutâneo* (pele + gordura → expõe o plano muscular), *até ao plano ósseo*, *só osso*
     (ex.: mandibulectomia segmentar), *composta*. Mostra área (cm²) e volume removido (cm³).
   - **Reconstruir por espelho**: preenche o defeito com a anatomia do lado contralateral (espelho no
     plano médio-sagital) — útil para estimar a forma/volume de enxerto ósseo ou retalho.
   - **Medir**: distância entre dois pontos.
   - Desfazer/Refazer (Ctrl+Z / Ctrl+Y), Repor. O registo do plano lista cada operação com métricas.
6. **Vistas 2D** (axial, coronal, sagital) sincronizadas com o modelo 3D, com sobreposição dos tecidos;
   clicar no modelo 3D posiciona os cortes nesse ponto.

## Arquitetura

```
src/core/dicom.ts         leitura DICOM (dicom-parser) e reamostragem isotrópica LPS
src/core/segmentation.ts  segmentação: maior componente, fecho morfológico, exterior, profundidade, tecidos
src/core/surfaceNets.ts   extração de isosuperfície (Surface Nets) + suavização de Taubin
src/core/meshing.ts       malhas por tecido e superfície corporal colorida por tecido
src/core/edits.ts         incisão, região (dissecção/ressecção/espelho), seleção por raio, desfazer
src/core/phantom.ts       fantoma sintético de cabeça e pescoço (HU) para demonstração/testes
src/worker/               processamento pesado num Web Worker (UI sempre fluida)
src/viewer/               cena 3D (three.js) e vistas 2D
```

Todo o processamento é feito sobre um **volume de etiquetas** (um tecido por voxel). As ferramentas
cirúrgicas alteram esse volume (com histórico reversível) e as malhas são regeneradas — isto garante
que um corte expõe sempre os planos reais da imagem do doente.

## Limitações atuais e próximos passos

- DICOM comprimido (JPEG/JPEG2000/RLE) ainda não é lido: converter antes com `gdcmconv --raw` ou `dcmdjpeg`.
- Segmentação por limiares: não distingue músculos individuais, glândulas, vasos ou nervos.
  Próximo passo: segmentação automática por IA (ex.: modelos tipo TotalSegmentator) para estruturas
  nomeadas (mandíbula, carótidas, jugular, parótida, tiroide, ECM…), e importação de RTSTRUCT/SEG.
- Os planos de corte não têm "tampa" (vê-se o interior das camadas).
- Retalhos locais (avanço, rotação, transposição) com deformação dos tecidos ainda não simulados —
  exigem um modelo biomecânico (elementos finitos / massa-mola) da pele.
- Registo/fusão TAC + RM do mesmo doente; planeamento de fíbula/crista ilíaca com osteotomias;
  guardar/abrir planos.
