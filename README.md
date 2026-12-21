<p align="center"><img src="public/icon.svg" width="96" alt="SurgiPlan"></p>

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

### Imagens JPEG / PNG (não DICOM)

- Botão **Imagens JPEG / PNG (não DICOM)…** (ou arrastar só imagens): cortes seguidos, ordenados pelo nome
  (ordem natural: corte2 antes de corte10), com pré-visualização.
- O utilizador indica o **plano** (axial/coronal/sagital), o sentido da 1.ª imagem, o **tamanho do píxel**, a
  **distância entre cortes** e, na TAC, a **janela** com que as imagens foram exportadas (para converter cinzento em
  HU); opção de imagens em negativo; aviso se houver anotações a cores.
- Os limiares da segmentação adaptam-se à janela (o ar e o osso saturam fora dela).
- O volume fica marcado como **não DICOM** (aviso permanente no 3D, no registo e no relatório): tamanhos e
  densidades aproximados — para ensino e explicação, **não** para medições, guias de corte ou placas.
- Validação: os cortes JPEG (janela 40/400) de uma TAC real reconstroem o mesmo campo (281 × 281 × 327 mm), com
  corpo, pele e gordura a ±1 % do DICOM; o osso fica cerca de 28 % abaixo porque satura nessa janela (melhor
  exportar em janela de osso).

### Testes

`npm test` corre os testes unitários. `npm run e2e` corre os testes no navegador que só usam o fantoma
(precisa da app em `http://localhost:4173`: `npm run build && npx vite preview --port 4173`). No GitHub, o
workflow `pages.yml` corre ambos antes de publicar no GitHub Pages; se falharem, nada é publicado e as capturas
ficam como artefacto do workflow.

### Publicar (alojamento estático)

`npx vite build --mode artifact` gera `dist-artifact/`, uma versão com todos os ficheiros ≤ 15 MB (a IA usa o
ONNX Runtime só em WebAssembly, sem WebGPU) que funciona sem os cabeçalhos COOP/COEP — a IA corre então num só
thread. `npm run build` continua a gerar `dist/` completo (WebGPU + multi-thread quando o servidor envia COOP/COEP).

## Interface

- **Procurar (⌘K / Ctrl+K, ou `/`)**: encontra qualquer ferramenta, secção ou botão pelo nome (sem acentos,
  com sinónimos como «opg», «pdf», «dente»), abre a etapa certa, destaca o cartão e executa a ação.
- **Verificação**: lista de verificação do plano antes do bloco. Itens verificados automaticamente (exame
  DICOM, segmentação, estruturas críticas marcadas e poupadas, margem ao tumor, reconstrução do defeito
  ósseo, implantes, via aérea, plano guardado, relatório) e itens confirmados pela equipa (identidade e
  lado, reunião multidisciplinar, consentimento, anestesia, guias esterilizados). Cada item em falta tem
  um botão «Ir»; a lista entra no relatório e é guardada com o plano.
- **Tema claro/escuro** (botão lua/sol): o tema claro é mais legível com muita luz; as vistas 2D ficam
  sempre com fundo preto. A escolha fica guardada no navegador.

- **Barra superior** — exame aberto (com selo DICOM / NÃO DICOM / DEMONSTRAÇÃO / PLANO) e ações rápidas:
  Abrir, Guardar, Desfazer/Refazer, Relatório, Bloco, Doente e Ajuda (?).
- **Etapas à esquerda** — Exame → Anatomia → Cirurgia → Oncologia → Reconstrução → Bloco & doente. Cada etapa
  mostra só os painéis dessa fase; um ponto verde marca as etapas já trabalhadas. Clicar outra vez na etapa
  ativa esconde o painel e alarga a vista 3D.
- **Ecrã inicial** — sem exame aberto, a vista 3D mostra as formas de começar (pasta DICOM, ficheiros, PACS,
  imagens JPEG/PNG, demonstração); as outras etapas indicam que é preciso abrir um exame primeiro.
- **Barra de estado** — orientação, ajuda da ferramenta ativa e dimensões do volume.
- `?todas` no endereço mostra todas as secções ao mesmo tempo (ecrãs grandes e testes automáticos).
- **Visita guiada** — na ajuda (?) ou no ecrã inicial: abre a demonstração e mostra, passo a passo, as partes
  principais da interface.
- **Idioma** — botão EN/PT na barra superior. A interface fixa está traduzida para inglês; mensagens, relatórios
  e nomes de estruturas continuam em português.
- **Gravação automática** — depois de cada operação, o plano (com a imagem) é gravado neste navegador
  (IndexedDB). Se a página fechar, o ecrã inicial oferece "Recuperar o trabalho anterior" ou "Descartar".
- **Tablet** — no ecrã tátil os botões são maiores; em vertical os cortes 2D passam para baixo do 3D.
- **Aplicação instalável e sem rede** — depois da primeira visita, a app funciona sem internet e pode ser
  instalada (ícone na barra de endereço / "Adicionar ao ecrã principal"). O mesmo service worker ativa o
  isolamento de origem, para a IA usar vários núcleos mesmo no GitHub Pages. `?nosw` desliga-o.
- **Privacidade e aviso legal** — na ajuda e no ecrã inicial.
- **Precisão no relatório** — o relatório indica a grelha de trabalho, o píxel e a distância entre cortes da
  aquisição, a incerteza das distâncias (± 1 voxel efetivo) e a de cada volume (maior nas estruturas pequenas).
- **Vários núcleos** — a leitura DICOM, a separação dos tecidos (transformada de distância e filtro gaussiano
  por linhas) e as malhas 3D são repartidas por vários workers (até 8). Com isolamento de origem a memória é
  partilhada (SharedArrayBuffer); sem ele, cada worker recebe a sua parte. O resultado é idêntico ao de 1 núcleo.
- **Definições automáticas por aparelho** — a app deteta núcleos, memória e GPU e escolhe a qualidade inicial
  (Alta só em aparelhos potentes, p. ex. iPad M‑series ou computador recente). Se uma abertura anterior não
  terminou (falta de memória), a qualidade desce automaticamente um nível.
- **Painel de desempenho** — na etapa Exame: aparelho detetado, núcleos a usar (automático ou fixo), tempo de
  cada passo e exportação de um relatório de desempenho.
- **Apple Pencil / caneta** — no pincel 2D a pressão altera o tamanho do pincel e os traços são contínuos (todos
  os eventos intermédios); ao pairar mostra-se o cursor com o tamanho real. Na vista 3D, ao pairar mostra-se o
  ponto da superfície onde vai cair o clique; na incisão e na região a caneta desenha um traço contínuo
  (um ponto a cada 3–5 mm) enquanto os dedos continuam a rodar o modelo. Toques da palma são ignorados.

## Fluxo de trabalho

1. **Dados de imagem** — "Abrir pasta DICOM" (ou arrastar a pasta para a janela 3D). Lê DICOM não comprimido
   e comprimido (**RLE, JPEG Lossless, JPEG baseline, JPEG Extended 12 bits, JPEG-LS, JPEG 2000** — os dois últimos em
   WebAssembly), em ficheiros de um corte ou **multi-frame** (Enhanced CT/MR, com posição/orientação por frame).
   Qualquer orientação de aquisição (axial, coronal, sagital, gantry tilt) é reamostrada para uma grelha
   isotrópica alinhada com o doente (LPS). Se a pasta tiver várias séries, escolha-a na lista.
2. **Segmentação por planos** — limiares em HU na TAC (corpo/ar −400, gordura −200…−30, osso ≥ 250, pele 2,5 mm).
   Na RM os limiares são estimados automaticamente (Otsu) e devem ser ajustados; o osso cortical não é segmentável
   por limiar em RM.
3. **Camadas anatómicas** — visibilidade, cor, opacidade, volume (cm³) e exportação **STL**. A "Pele" é a superfície
   corporal contínua: nas paredes de incisões e ressecções mostra a cor do tecido exposto.
4. **Estruturas anatómicas** (vasos, nervos, glândulas, tumor…)
   - **Segmentação automática (IA) no navegador**: modelos nnU-Net do TotalSegmentator exportados para ONNX e
     executados com ONNX Runtime Web (WebGPU, ou WebAssembly multi-thread). Ver "IA" abaixo.
   - **Importar NIfTI** (.nii/.nii.gz): uma estrutura por ficheiro (saída por omissão do
     [TotalSegmentator](https://github.com/wasserth/TotalSegmentator), ex. tarefas `headneck_bones_vessels`,
     `head_glands_cavities`, `craniofacial_structures`) ou um mapa multi-etiqueta. Nomes traduzidos e estruturas
     críticas (carótidas, jugulares, nervos, medula…) reconhecidas automaticamente.
   - **Crescimento de região**: clique numa vista 2D dentro da estrutura (ex.: lúmen da carótida com contraste).
   - **Estruturas críticas ⚠**: preservadas na dissecção (os tecidos à volta são removidos e a estrutura fica
     exposta na ferida); alertas de **lesão** e de **margem** (distância < margem de segurança) em cada operação;
     distância à estrutura crítica mais próxima mostrada enquanto se desenha.
5. **Planos de corte** — sagital, coronal e axial.
6. **Guardar / abrir planos** — ficheiro `.surgiplan` com segmentação, edições (com desfazer), estruturas, notas,
   medições, retalho, fíbula, mandíbula (guias, placa) e parâmetros. Sem a imagem (~150 KB; reabre-se sobre a mesma
   série DICOM, verificada por assinatura) ou com a imagem incluída (abre sem o DICOM).
7. **Simulação cirúrgica**
   - **Incisão**: traçado sobre a pele; profundidade, abertura dos bordos, largura no fundo; pode poupar osso.
   - **Região**: contorno na pele → dissecção por planos (retalho cutâneo, até ao plano ósseo, só osso, composta) ou
     **reconstrução em espelho** do lado contralateral. A região segue a superfície (cada voxel pertence-lhe se o
     ponto de pele mais próximo estiver dentro do contorno).
   - **Retalho local**: avanço unipediculado, rotação, romboide de Limberg, **bilobado** (Zitelli), **V-Y** e
     **nasogeniano** (transposição) desenhados sobre a pele (tamanho,
     proporção, orientação). A pele à volta é simulada como uma rede elástica com as incisões abertas e os bordos
     suturados → pele deformada, animação do movimento e **mapa de tensão** (estiramento %), com métricas
     (tensão nas suturas, p95/p99, encerramento, áreas). Inclui o **encerramento direto fusiforme** (elipse
     comprimento/largura ajustável). **Modelo da pele** (por omissão): curva J não linear (macia até ~15 %,
     endurece acima de 25 %, quase sem resistência à compressão), anisotropia segundo as **RSTL** (direção
     ajustável; perpendicular estica ~1,6 ×), **descolamento** com raio ajustável (fora dele a pele fica presa ao
     plano profundo), áreas com estiramento > 30 %, **pregas («dog-ears»)** e índice de tensão nas suturas.
     «Comparar desenhos neste ponto» simula os quatro desenhos e ordena-os.
   - **Fíbula**: clique ao longo do contorno mandibular a reconstruir → cadeia ótima de segmentos de fíbula
     (comprimento mínimo, desvio máximo), **ângulos das cunhas de osteotomia** e respetiva rotação à volta do eixo,
     esquema de corte, comprimento a colher; **STL dos segmentos** (posição final, para modelo/pré-moldagem da placa)
     e **STL do guia de corte da fíbula** com fendas para a serra.
   - **Mandíbula**: clique nos locais das osteotomias sobre a cortical vestibular (o clique atravessa os tecidos
     moles) → planos de corte perpendiculares ao eixo do osso (PCA local) → **ressecção segmentar** (reversível),
     **guias de corte** específicos do doente (negativo da cortical vestibular, 3 mm, fenda para a serra no plano de
     osteotomia, 3 furos de fixação) e **placa de reconstrução pré-moldada** à superfície (osso + fíbula/espelho),
     com furos a cada 7 mm e contagem de parafusos por coto. Na Fíbula: "usar contorno da mandíbula" e "aplicar ao
     modelo" inserem os segmentos no modelo 3D. STL dos guias, da placa e do **modelo para moldagem** (mandíbula +
     reconstrução).
   - **Medir**, Desfazer/Refazer (Ctrl+Z / Ctrl+Y), Repor. O registo do plano lista cada operação com métricas.
8. **Vistas 2D** (axial, coronal, sagital) sincronizadas com o modelo 3D, com sobreposição de tecidos e estruturas.

| Estruturas do fantoma | Dissecção cervical com vasos preservados | Retalho romboide (tensão) | Fíbula |
|---|---|---|---|
| ![](docs/estruturas.png) | ![](docs/estruturas-disseccao.png) | ![](docs/retalho-romboide.png) | ![](docs/fibula.png) |

### IA de segmentação no navegador

Modelos abertos do **TotalSegmentator** (Wasserthal et al.), exportados para ONNX e executados no navegador
(ONNX Runtime Web: WebGPU, ou WebAssembly multi-thread). Escolhem-se vários de uma vez (conjuntos pré-definidos) e
correm em sequência; cada classe passa a ser uma estrutura nomeada (vasos, nervos e canais = críticas).

| Modelo | Estruturas |
|---|---|
| Mandíbula, dentes e crânio | mandíbula, dentes superiores/inferiores, crânio, seios maxilares e frontais |
| Ossos e vasos do pescoço | carótidas e jugulares internas, cartilagens tiroide/cricoide, hioide, via aérea laríngea, arcadas zigomáticas, estiloides |
| Glândulas e cavidades | parótidas, submandibulares, olhos, cristalinos, nervos óticos, naso/oro/hipofaringe, fossas nasais, canais auditivos, palato |
| Músculos da cabeça | masséter, temporal, pterigoides, língua, digástrico |
| Músculos do pescoço (2 partes) | ECM, constritores da faringe, trapézio, platisma, elevador da escápula, escalenos, esternotiroideu, tiro-hioideu, pré-vertebrais |
| Tiroide, traqueia e esófago · Vértebras C1–T1 · Grandes vasos · Clavículas e medula | do TotalSegmentator geral (1,5 mm), só as classes cervicais |
| Dentes e canal alveolar inferior | dentes por quadrante, **canais alveolares inferiores** (críticos), canais incisivos, implantes, coroas, pontes — treinado em CBCT (ToothFairy3): validar em TAC |

- **Ficheiros dos modelos** (≈ 60 MB cada, pesos em float16): não estão no repositório. Gere-os uma vez com
  `bash tools/export_all_models.sh` (requer `pip install TotalSegmentator onnx onnxruntime`) e carregue-os todos de uma
  vez em "Segmentação automática (IA) → Carregar modelos…" (ficam guardados no navegador), ou publique-os em `models/`.
- A imagem é amostrada **diretamente dos cortes DICOM originais** na grelha de cada modelo (RAS), com B-spline cúbica no
  plano e vizinho mais próximo entre cortes anisotrópicos (como o nnU-Net), normalização TAC, janela deslizante com
  ponderação gaussiana, espelhamento (TTA) quando o modelo o usa, e argmax — equivalente ao nnU-Net v2.
- Com a **mandíbula da IA**, a ressecção segmentar e os guias de corte ficam limitados à mandíbula (sem "fugir" para a
  maxila ou dentes em oclusão); o **canal alveolar inferior** entra nos alertas das osteotomias.
- Desempenho em CPU (WebAssembly, 4 threads): ~20 s por janela 96×160×160; o painel estima o tempo total. Com WebGPU é
  muito mais rápido. O servidor tem de enviar COOP/COEP (configurado no `vite dev/preview`).
- **Validação** (TAC cervical real do TCIA): motor do SurgiPlan vs nnU-Net com a mesma entrada: 99,998 % dos voxels
  iguais; pipeline completo: Dice 0,92–0,96 (estruturas maiores) e 0,85–0,88 (carótidas internas). Exportação com pesos
  float16: argmax 99,99–100 % igual ao PyTorch em todos os modelos.

### Adenopatias cervicais (deteção assistida)

Não existe modelo aberto de IA para gânglios cervicais. O SurgiPlan propõe **candidatos** (nódulos de partes moles
rodeados de gordura, fora das estruturas já segmentadas — corra antes a IA "Marcos para níveis ganglionares"), mede o
**eixo curto axial** (suspeito ≥ 10 mm, ≥ 11 mm no nível II), assinala forma arredondada e possível necrose central e
atribui o **nível I–VI** (Som et al.) a partir do hioide, cricoide, ECM, submandibulares, carótidas e clavículas.
**Cada candidato tem de ser confirmado ou rejeitado** pelo cirurgião; os confirmados ficam no plano e no registo.

### Validação com dados reais

A leitura DICOM, a reamostragem e a segmentação foram testadas com uma TAC cervical com contraste pública e
anonimizada do [TCIA](https://www.cancerimagingarchive.net/) (série adquirida em orientação coronal, 131 cortes,
convertida para JPEG 2000 para testar os descodificadores). Nota: as séries do TCIA têm a face anonimizada
("Clean Pixel Data"), que aparece como um bloco uniforme sobre a face.

### Via aérea e traqueotomia

Relatório para a anestesia e para o planeamento de traqueotomia/cricotirotomia: perfil da área do lúmen ao longo da via
aérea (seguimento corte a corte), área mínima e estreitamento em relação à traqueia (com aviso de glote em adução),
subglote, membrana cricotiroideia, local de traqueostomia (profundidade pele–traqueia), istmo da tiroide, tronco
braquiocefálico alto, distâncias tiromentoniana/hiomentoniana e distância tumor–via aérea. Registo local e anónimo de
desfechos (Cormack-Lehane, técnica, traqueotomia) com exportação CSV, para no futuro treinar um preditor do serviço.

### Tumor e oncologia

- **Pincel** nas vistas 2D (axial, coronal, sagital) para contornar o tumor (ou corrigir qualquer estrutura).
- **Margem** (mm) mostrada como camada translúcida e **ressecção em bloco** do tumor + margem (com ou sem osso e pele,
  preservando as estruturas críticas), com a tabela do que foi removido por estrutura (ex.: % de língua que resta).
- **Tumor × mandíbula**: distância mínima, área de contacto, altura óssea no local e osso residual numa
  mandibulectomia marginal.
- **Níveis do esvaziamento cervical** (IA, IB, IIA, IIB, III, IV, VA, VB, VI) como regiões 3D, por lado.
- **Trajetos estimados** do nervo espinhal acessório e do ramo marginal mandibular (estruturas críticas).

### Laringe e hipofaringe

Cartões **Oncologia › Laringe e hipofaringe** e **Reconstrução › Faringe e traqueostoma** (código em `src/core/larynx.ts`):

- **Subsítios e T sugerido (TNM 8.ª ed.)** — referências a partir do hioide e das cartilagens tiroide e cricoide (plano glótico estimado), percentagem do tumor em supraglote/glote/subglote, seios piriformes, parede posterior, retrocricoide e esófago cervical; comissuras, linha média, espaços pré-epiglótico e paraglótico, contacto com cartilagens, extensão subglótica, tecido extralaríngeo, distância à coluna e envolvimento carotídeo. A mobilidade, a aritenoide fixa, a radioterapia prévia e a função pulmonar são indicadas à mão. As medidas que a TAC não garante (invasão cartilagínea, espaços, plano glótico) aparecem a âmbar com **?**.
- **Laringectomias** — cordectomia (tipo ELS I–VI), supraglótica horizontal, supracricoide CHEP/CHP, hemilaringectomia vertical, total, total + faringectomia parcial e faringolaringectomia, cada uma com critérios de elegibilidade (✓/✕/?) e veredito; peça em 3D com margem ao tumor e aplicação ao plano (entra no histórico, no relatório e na comparação A/B).
- **Defeito faríngeo** — mucosa que fica no ponto mais estreito, defeito circunferencial, comprimento e entrada torácica → encerramento primário, retalho em remendo ou reconstrução tubular (ALT/radial/jejuno).
- **Margem inferior e extensões** — distâncias à cricoide, fúrcula e hioide, anéis traqueais, indicação de tiroidectomia e níveis do esvaziamento por subsítio.
- **Traqueostoma e prótese fonatória** — nível e diâmetros da traqueia, profundidade pele–traqueia, espessura da parede traqueoesofágica (pelo ar do esófago ou pelo seu centro) e tamanho de prótese sugerido para punção primária.
- **Exposição transoral e endoscopia virtual** — linha de vista incisivos → comissura anterior em 3D com classificação (favorável/intermédia/difícil, usando também as distâncias tiro/hiomentonianas do relatório de via aérea) e percurso endoscópico da orofaringe à traqueia (deslizador, ▶, Esc para sair).

- **Cartilagens automáticas** — deteta a tiroide (escudo anterior), a cricoide (anel completo) e o hioide à volta do lúmen, mesmo pouco ossificadas; compara a densidade da cartilagem junto ao tumor com o lado oposto (esclerose ou lise/erosão, sinal indireto assinalado como incerto).
- **RM registada** (Exame › Fusão) — em T1, percentagem de gordura preservada nos espaços pré-epiglótico e paraglóticos; em T2, sinal da cartilagem junto ao tumor comparado com o tumor (critérios de Becker: semelhante = invasão provável; mais alto = inflamação).
- **Mapa endoscópico** — esquema clicável em vista de laringoscopia (epiglote supra/infra-hioide, pregas ariepiglóticas, aritenoides, bandas, cordas, comissuras, subglote, seios piriformes, parede posterior, retrocricoide, valécula, base da língua); junta-se à TAC no T (subsítios supraglóticos, T1a/T1b).
- **Cirurgia transoral (TLM/TORS)** — margem profunda até à tiroide, extensão subglótica, distância das carótidas ao lúmen faríngeo (medialização), pedículo laríngeo superior estimado, laringoscópio e posição sugeridos.
- **Parciais passo a passo** — supraglótica, CHEP, CHP e hemilaringectomia: passos, planos de corte em 3D e distância/tensão da pexia.
- **Retalho para o defeito** — largura e comprimento da ilha (neofaringe ≈ 9 cm de circunferência), molde 1:1 em SVG para imprimir, vasos recetores mais próximos.
- **Radioterapia** — dose do RTDOSE na faringe e na pele do estoma → risco de fístula e reforço com peitoral/tecido não irradiado.
- **Registo de desfechos** (Bloco & doente) — pT, margens, fístula, estenose, prótese real, voz, FOIS; concordância com as sugestões e exportação CSV (só no navegador, sem identificação).
- **Relatório para a reunião multidisciplinar** — uma página com o esquema dos subsítios, T, opções e critérios, reconstrução, peça em 3D e imagens da endoscopia virtual.

São estimativas geométricas para apoio à decisão: confirmar sempre com endoscopia, palpação/mobilidade e RM.

### Tiroide, parótida, orofaringe e seios perinasais

Cartões em **Oncologia** (código em `src/core/thyroid.ts`, `parotid.ts`, `oropharynx.ts`, `sinonasal.ts`):

- **Tiroide e paratiroides** — volume por lobo e istmo, nódulos (estruturas com «nódulo» no nome); traqueia seguida corte a corte: desvio máximo, área mínima vs área de referência, padrão da compressão e extensão; **extensão retroesternal** (fúrcula pelo manúbrio/clavículas ou detetada na TAC, arco aórtico pelo tronco braquiocefálico, mediastino posterior, largura vs abertura torácica, exame truncado) e **via sugerida** (cervical / avaliar com cirurgia torácica / esternotomia); **nervos laríngeos recorrentes** estimados no sulco traqueoesofágico (oblíquo à direita) com a distância à glândula e aos nódulos; **zonas prováveis das paratiroides**; **compartimento central (nível VI)** entre as carótidas, do hioide à fúrcula. Tudo pode ser gravado como estruturas.
- **Parótida** — plano estimado do nervo facial lateral à veia retromandibular (estrutura, se existir; senão estimada atrás do ramo da mandíbula), lobos superficial e profundo, relação do tumor com o plano, extensão parafaríngea (medial ao ramo) e sugestão: parotidectomia superficial (parcial/extracapsular), total com preservação do nervo, ou abordagem transcervical-transparotídea; risco para o nervo.
- **Orofaringe (TORS)** — amígdala/parede lateral, base da língua, parede posterior, palato mole; distância à carótida interna e trajeto retrofaríngeo/medializado, artéria lingual estimada a partir do hioide, margem profunda disponível, mandíbula e fáscia pré-vertebral; critérios (✓/✕/?) e veredito; risco hemorrágico e indicação de **ligadura transcervical profilática** dos ramos da carótida externa. Usa a exposição transoral do cartão da laringe, se calculada.
- **Seios perinasais e base do crânio** — globos oculares (estrutura ou deteção automática), órbita (globo + gordura), invasão da periórbita/gordura/globo; teto ósseo da base anterior e extensão intracraniana; distâncias ao nervo ótico e à carótida interna (estruturas da IA «Glândulas e cavidades» ou trajetos estimados); **corredores endoscópicos** (transetmoidal, transcribriforme, Draf IIb/III, maxilectomia medial/pré-lacrimal, transesfenoidal/transpterigoide) e limites que obrigam a via aberta ou combinada.

Os nervos, as paratiroides e as artérias marcadas como «estimado» não se veem na TAC: servem para orientar, não substituem a identificação e a neuromonitorização.

### Cavidade oral, base do crânio, pele, TNM e via aérea

Cartões em **Oncologia** (código em `src/core/oralCavity.ts`, `neckPlan.ts`, `lateralSkullBase.ts`, `skinGland.ts`, `tnm.ts`, `airwayPlan.ts`; interface em `src/ui/headNeckTool.ts`):

- **Cavidade oral e mandíbula** — subsítio (língua, pavimento, rebordo, jugal, palato, trígono retromolar); **profundidade de invasão (DOI)** medida a partir de um plano ajustado à mucosa normal adjacente (a parte exofítica não conta) ou indicada pela RM/ecografia; **T sugerido (TNM 8)**; distância à cortical, erosão cortical vs invasão medular; **mandibulectomia marginal ou segmentar** com a altura óssea que fica (mandíbula irradiada → segmentar); comprimento do segmento e número de segmentos passados ao **plano da fíbula**.
- **Esvaziamento cervical por subsítio** — níveis de cada lado pelo local, T, DOI, linha média e gânglios confirmados; risco oculto por nível; estruturas a preservar (XI, VJI, ECM, marginal mandibular, canal torácico, frénico) ou a sacrificar se invadidas; níveis desenhados em 3D.
- **Nasofaringe, parafaríngeo e fossa infratemporal** — compartimento (pré/pós-estiloide pela posição da carótida, fossa infratemporal/pterigopalatina), distâncias à carótida, jugular, parótida, ramo, forâmenes oval/redondo, trompa e carótida petrosa (estimados se não segmentados) e abordagens: endonasal, transpterigoide, Denker/pré-lacrimal, transcervical(-transparotídea), transmandibular, infratemporal (Fisch).
- **Osso temporal** — estadiamento de Pittsburgh do carcinoma do canal auditivo externo, ressecção lateral/subtotal/total, nervo facial intratemporal e reconstrução.
- **Pele, melanoma e glândula submandibular** — margens por histologia (CBC, CEC, melanoma por Breslow) e zona H, T, gânglio sentinela com as bacias de drenagem prováveis a partir da posição do cursor, retalho local pelo tamanho do defeito; glândula submandibular: excisão vs nível I e nervos marginal, lingual e hipoglosso.
- **TNM sugerido** — N clínico das adenopatias confirmadas (não-HPV, p16+, tiroide, nasofaringe) e estádio por localização.
- **Plano de via aérea** — tubo pelo calibre traqueal medido, técnica de intubação, critérios de traqueotomia (TORS, cavidade oral com retalho livre/segmentar, traqueomalácia) e risco de intubação difícil na lista de verificação.
- **Relatório MDT por região** (tiroide, parótida, TORS, seios, cavidade oral, base do crânio) com imagens 3D, TNM, esvaziamento e via aérea.
- **Segmentar com IA** (cartão dos seios) — corre os modelos que segmentam globos, nervos óticos e carótidas internas e repete a análise com as estruturas reais em vez dos trajetos estimados.

Em **Reconstrução**, **Retalho livre: escolha e pedículo** ordena ALT, antebraço radial, escápula, fíbula, DCIA, grande dorsal, reto e MSAP pelo defeito simulado (volume, ilha, osso, transfixivo, doença arterial, IMC, implantes) e calcula o pedículo necessário até à artéria recetora, com a linha em 3D. Em **Bloco & doente**, o **Registo de resultados** guarda por região House-Brackmann, paralisia recorrente, hipocalcemia, hemorragia pós-TORS, margens, DOI patológica… com o TNM e o plano sugeridos ao lado dos reais e calcula as taxas e a concordância (exporta CSV).

### Radioterapia, validação e seguimento

Cartões em **Bloco & doente** (código em `src/core/rtBed.ts`, `validation.ts`, `larynxPostop.ts`):

- **Leito operatório para radioterapia** — a partir da ressecção aplicada ao plano e do tumor dessa região: leito tumoral (cavidade + anel), zonas de **margem próxima** (< 5 mm, ajustável) e de **margem positiva provável** (≤ 1 mm), tumor fora da peça; gravadas como estruturas e exportadas em **RTSTRUCT/SEG** (Exame › Hospital) com o resto das estruturas (a peça da laringectomia, os nervos estimados e o nível VI incluídos).
- **Validação com contornos de referência** — abre um NIfTI de etiquetas feito por um especialista na mesma TAC (+ nomes em ITK-SNAP/JSON/CSV), emparelha as etiquetas com as estruturas (nome ou sobreposição) e mede Dice, HD95, distância média de superfície, diferença de volume e desvio do centroide; acumula por estrutura ao longo dos casos e exporta CSV. A concordância do T e da prótese continua no registo de desfechos da laringe.
- **Laringe — planeado vs real** — com a TAC pós-operatória (cartão «Resultado pós-operatório»): percentagem da cartilagem planeada que foi removida, cartilagem remanescente ou removida fora do plano, posição da prótese fonatória em relação à punção planeada e comprimento medido; um botão preenche o registo de desfechos.

### Resgate, maxilectomia, CTV adjuvante, seguimento e assistente de caso

Código em `src/core/salvage.ts`, `maxillectomy.ts`, `fibulaImplants.ts`, `neckPostop.ts`, `rtAdjuvant.ts`, `followUp.ts`, `registryCrypto.ts`; interface em `src/ui/headNeck4Tool.ts`:

- **Assistente de caso** (topo de Oncologia) — escolhe-se o tipo de caso (cavidade oral, orofaringe, laringe, tiroide, parótida, seios/maxila, base do crânio, pele, recidiva/resgate) e aparecem os passos pela ordem; cada passo abre o separador e o cartão certos. Opção para mostrar só os cartões desse caso.
- **Recidiva e cirurgia de resgate** — graus de contacto do tumor à volta de cada carótida, corte a corte (< 180°, 180–270°, ≥ 270° = encarceramento) e extensão ≥ 180°; plano pré-vertebral; distância à base do crânio; crescimento e tempo de duplicação face ao exame anterior; ressecabilidade e indicação para teste de oclusão da carótida.
- **Maxilectomia e órbita** (Reconstrução) — classe de Brown (I–VI, a–d) do defeito simulado, palato removido por lado, área do pavimento da órbita (> 2 cm² → reconstrução rígida), reconstrução recomendada e decisão de preservar/exenterar a órbita.
- **Implantes na fíbula planeada** (cartão dos implantes) — posições ao longo dos segmentos, longe das osteotomias, com o desnível até à crista original: aconselha fíbula mais alta, «double-barrel» ou distração.
- **Retalho livre** — a folga do pedículo na tabela usa o mesmo trajeto da linha 3D; os vasos recetores são ordenados preferindo ramos da carótida externa e as veias jugular externa ou o tronco tirolinguofacial (no pescoço irradiado, vasos fora do campo).
- **Volumes para radioterapia adjuvante** (Bloco) — CTV do leito (60 Gy; 66 Gy com margem próxima/positiva ou ENE), níveis esvaziados (60 Gy se pN+, 54 Gy se pN0) e eletivos (54 Gy), sem sobreposição; gravados como estruturas e exportados em RTSTRUCT.
- **Esvaziamento real vs planeado** (Bloco) — com a TAC pós-operatória: gordura removida por nível (esvaziado/parcial/intacto), estruturas preservadas (jugular, ECM, submandibular), concordância com o plano; preenche o registo, onde os gânglios da peça por nível («IIa 1/12; III 0/8») dão a taxa de metástase por nível.
- **Seguimento** (Bloco) — calendário de consultas, PET-TC, imagem, TSH e TAC de tórax (fumadores) a partir do fim do tratamento; guarda os gânglios e o volume do tumor de cada exame por código e compara com o anterior (novo, aumentou, diminuiu, desapareceu).
- **Registo cifrado** — exporta resultados e seguimento num ficheiro `.spreg` cifrado com senha (AES-GCM 256, PBKDF2) e importa juntando sem duplicados, para reunir casos de vários computadores sem servidor.

### Guias da maxila e da fíbula com implantes

- **Guia de corte da maxilectomia + obturador** (cartão «Maxilectomia e órbita») — a partir da ressecção óssea simulada: casca de 3 mm sobre o osso que fica, 10 mm à volta da osteotomia, com o bordo a 1 mm do corte para a serra seguir; 3 furos de fixação de 1,5 mm afastados do corte; superfície de osteotomia em cm². Molde do obturador (bolbo do defeito abaixo da órbita, reduzido 1 mm). Ambos em 3D e STL (`src/core/maxillaGuide.ts`).
- **Placa × implantes** (cartão dos implantes) — cada parafuso da placa de reconstrução contra os implantes na fíbula (distância entre eixos menos os raios, folga ≥ 1 mm): parafuso normal, monocortical mais curto ou furo vazio, desenhados a verde/âmbar/vermelho, e aviso se um segmento ficar com menos de 2 parafusos (`src/core/fibulaPlate.ts`).
- **Guia único da fíbula com implantes** — o guia de corte da fíbula dadora passa a ter, além das fendas das osteotomias, mangas de perfuração (Ø 2 mm) na posição e ângulo de cada implante, calculados a partir da posição final (direção de flexão de cada cunha); implantes na face medial ficam assinalados para perfurar após a fixação.

### Tiroidectomia e traqueotomia no modelo

- **Tiroidectomia simulada** (cartão «Tiroide») — lobo-istmectomia direita/esquerda ou total, com ou sem esvaziamento do nível VI (ipsilateral/bilateral); a peça sai do modelo e entra no histórico (Ctrl+Z repõe). Preserva esófago, traqueia, vasos e nervos. Desenha os recorrentes (vermelho a < 10 mm da peça) e as zonas das paratiroides (vermelho se ≥ 50 % na peça) e estima o risco de hipocalcemia.
- **Traqueotomia simulada** (cartão «Via aérea») — anéis 1–2, 2–3 ou 3–4, cirúrgica ou percutânea; abre o trajeto da pele ao lúmen no modelo e indica profundidade pele–traqueia, istmo no trajeto, tronco braquiocefálico abaixo do estoma, largura do lúmen, cânula sugerida (incl. comprimento extra se a pele estiver a > 30 mm) e se a percutânea é razoável (`src/core/neckProcedures.ts`).

### Desempenho em tablets

- As distâncias com limite (margens, anéis, CTV) calculam-se só na caixa útil (resultado idêntico): o CTV adjuvante passou de ≈ 4,3 s para ≈ 0,45 s num volume de 29 M voxels.
- Resgate, maxilectomia, guia da maxila, níveis cervicais, CTV, esvaziamento real e implantes na fíbula correm num processo em segundo plano (`src/worker/analysis.worker.ts`), sem bloquear a interface; o volume e a TAC pós-operatória ficam em cache nesse processo. Sem workers, correm no processo principal. Os tempos aparecem no painel «Desempenho deste aparelho».

### Acrescentos: retalhos, perna, guias, importação, fusão e dose

- **Retalhos bilobado, V-Y e nasogeniano** — com o mesmo modelo de pele (curva J, RSTL, descolamento). Cada desenho
  tem os encerramentos diretos que lhe correspondem (defeito do 2.º lobo, haste do Y, área dadora nasogeniana); a
  tabela de comparação inclui os 7 desenhos e um índice de tensão nas suturas.
- **Fíbula a partir da TAC da perna** (cartão Fíbula, «TAC da perna») — encontra a tíbia e a fíbula corte a corte,
  mede o comprimento, o diâmetro (mín/médio/máx; o médio passa a ser usado no planeamento), a parte utilizável
  (6 cm abaixo da cabeça, 7 cm acima do maléolo) e as **perfurantes** (vasos realçados que saem pelo septo
  posterolateral) com a distância à cabeça. Verifica se os segmentos planeados cabem e sugere onde começar e a
  posição da ilha cutânea (`src/core/fibulaCT.ts`).
- **Numeração gravada nos guias** — os guias da fíbula têm o nº de cada segmento e P/D (proximal/distal) escavados
  0,8 mm na face superior; os guias mandibulares têm M1, M2… na asa (`src/core/engrave.ts`).
- **Importar RTSTRUCT e DICOM SEG** (cartão Hospital, ou automaticamente ao abrir a pasta) — contornos de outros
  sistemas (planeamento de radioterapia, navegação) passam a estruturas com nome e cor; verifica o Frame of
  Reference (`src/core/dicomImport.ts`).
- **Registo deformável** (Fusão, depois do rígido) — descritores locais tipo MIND + demons simétrico em 2 resoluções
  (funciona entre TAC e RM); mostra a semelhança antes/depois e o deslocamento médio/máximo; o campo é usado na
  sobreposição e na dose (`src/core/deformable.ts`). Confirmar sempre visualmente.
- **Soma de doses e EQD2** — várias RTDOSE (ex.: tratamento prévio + atual) somadas em dose física ou em EQD2
  (α/β e nº de frações por plano) para avaliar a reirradiação.
- **Limpeza automática após a IA** — remove ilhas pequenas (< 30 mm³ ou < 5 % do maior pedaço) e preenche buracos
  fechados de cada estrutura (`src/core/cleanup.ts`).
- **Tampas nos planos de corte** — a superfície cortada de cada estrutura opaca aparece preenchida com a sua cor
  (técnica de stencil), em vez de oca; desliga-se no cartão «Planos de corte».

### Detalhe das malhas 3D

As malhas saem das etiquetas com **desfoque restrito** (a superfície fica a menos de ½ voxel da máscara, pelo que
ossos finos não desaparecem nem engrossam) e, na TAC, com **projeção sub-voxel** («Detalhe sub-voxel», ligado por
omissão): os vértices do osso e da superfície do corpo vão até ao ponto onde a intensidade cruza o limiar da
segmentação, usando o volume parcial (`src/core/meshRefine.ts`). Paredes de ressecções simuladas não são puxadas de
volta. Medições e próximas iterações em [`docs/3d-detail-log.md`](docs/3d-detail-log.md).

### Modelo anatómico do pescoço (etapa «Modelo»)

Lógica complementar à segmentação: um **atlas anatómico de referência** do pescoço (adulto médio: nervos vago,
recorrentes, laríngeos superiores, hipoglosso, acessório, marginal da mandíbula, grande auricular, frénico, simpático,
lingual, ansa cervical, plexo braquial; carótidas e ramos, vertebrais, jugulares e veias tributárias; ECM, digástrico,
omo-hioideu, infra-hioideus, escalenos, milo-hioideu; tiroide, paratiroides, submandibulares, parótidas; hioide,
cartilagens e esófago) é **ajustado ao doente** (`src/core/neckAtlas.ts`):

1. **Marcos na TAC** — mento e gónios (mandíbula segmentada), hioide, incisura tiroideia, cricoide, face anterior da
   coluna em 4 níveis, pele anterior/lateral, lúmen traqueal e incisura jugular. Cada marco pode ser corrigido à mão
   (cursor das vistas 2D → «usar cursor»). Deformação por *thin-plate spline*.
2. **A imagem manda** — as estruturas segmentadas do doente (carótidas, jugulares, ECM, tiroide, glândulas,
   cartilagens, esófago) substituem as do atlas e entram como âncoras adicionais.
3. **Relações anatómicas** — as estruturas invisíveis na TAC são colocadas a partir das visíveis: vago atrás, entre a
   carótida e a jugular; recorrente no sulco traqueoesofágico (pelo lúmen traqueal); paratiroides atrás do lobo da
   tiroide; marginal sob o bordo da mandíbula; acessório e grande auricular pelo bordo posterior do ECM; hipoglosso a
   cruzar a carótida acima da bifurcação; ramos da carótida externa a partir dela; estruturas superficiais (jugular
   externa/anterior, grande auricular) à profundidade típica sob a pele; nada fica dentro de osso ou ar.
4. **Tumor** — estruturas que o atravessam são deslocadas para a sua superfície (ou só assinaladas como possível
   invasão); distância ao tumor por estrutura.
5. **Incerteza** — cada estrutura inferida mostra ± mm (auréola no 3D): fixa para as colocadas por relação, crescente
   com a distância às âncoras para as do atlas; erro de ancoragem por validação cruzada nos marcos.

Camada à parte (não altera o exame nem as outras etapas). As estruturas críticas inferidas podem ser convertidas em
estruturas do plano (alertas, exportação RTSTRUCT/SEG). **São estimativas**: confirmar com neuromonitorização,
Doppler e identificação cirúrgica.

Acrescentos do «Modelo» (`src/core/neckModelPlus.ts`, variantes e marcos sem IA em `neckAtlas.ts`):

- **Marcos sem IA** — sem segmentação, o mento, os gónios e o hioide são procurados no osso (colunas de osso
  anterior na linha média e componente 3D da mandíbula); a cricoide pelo anel calcificado à volta do lúmen, ou
  estimada 4 cm abaixo do hioide (assinalado como estimativa).
- **Variantes** — artéria subclávia direita aberrante (vaso com contraste retroesofágico junto à linha média, abaixo
  da cricoide) → laríngeo inferior direito **não recorrente** desenhado a partir do vago ao nível da laringe (também
  forçável à mão); altura da bifurcação carotídea em relação ao hioide (medida se a carótida interna/externa estiver
  segmentada); **tronco linguofacial e origem da tiroideia superior** em angio-TAC (`src/core/vesselBranches.ts`):
  o lúmen da carótida com contraste é seguido sem IA a partir do eixo previsto, a bifurcação é medida onde o lúmen se
  divide, e os ramos anteriores que saem do eixo são agrupados e prolongados até ele (origem): a descer para a tiroide
  = tiroideia superior (da comum, da bifurcação ou da externa — o modelo passa a desenhá-la a partir dessa origem); a
  subir da externa = lingual e facial (separadas, ou num tronco comum). Só decide com lúmen ≥ 250 HU (fase arterial);
  em fase venosa ou sem contraste fica «indeterminada» com a razão.
- **Estruturas em risco no plano** — as ressecções/esvaziamentos simulados ativos são cruzados com o modelo: distância
  com sinal ao campo, fração dentro e P(no campo) ≈ Φ(−d/σ); vai para o registo do plano e o relatório (consentimento).
- **Níveis ganglionares em 3D** — o mapa de níveis usa as estruturas do modelo quando a IA não segmentou o hioide,
  a cricoide, os ECM, as submandibulares, as carótidas ou as jugulares; malhas, volumes e conversão em estruturas.
- **Espaços fasciais** — carotídeo, visceral, retrofaríngeo, pré-vertebral e parafaríngeo (aproximação geométrica numa
  grelha de 2 mm) e o volume/fração do tumor em cada um.
- **Registo de exatidão** — depois da cirurgia, regista-se onde a estrutura estava (cursor): erro em mm vs incerteza
  prevista, cobertura a 2σ e fator de calibração por estrutura; guardado só no aparelho (sem dados do doente),
  exportável em CSV e aplicável à incerteza (calibração local, ≥ 3 registos).
- **Exportação glTF** (`.glb`, com cores; opcionalmente com o osso), **secção no relatório do plano**, cálculo no
  **processo em segundo plano** e **modo de estudo** («onde está o nervo X?», corrigido pelo modelo).
- **O modelo segue o plano** — com «Seguir o plano» ligado, cada operação (e cada desfazer/refazer) recalcula o risco
  em segundo plano, sem premir «Calcular»: as estruturas ressecadas (≥ 95 % no campo) saem do 3D e ficam marcadas
  «ressecada no plano», as parcialmente no campo ficam translúcidas, e o registo do plano diz o que mudou.
- **Modo bloco** — em cada passo, a lista das estruturas do modelo em risco **nesse passo** (só a operação do passo),
  com a distância, a incerteza (±σ) e P(no campo); a estrutura crítica mais próxima é destacada no 3D.
- O atlas e as análises do modelo são carregados só quando a etapa «Modelo» é usada (chunk à parte, ~44 KB).

#### Validação em TAC reais (sem IA)

Duas TAC cervicais públicas (TCIA, anonimizadas com a face apagada) foram usadas para afinar e medir os marcos sem IA
e a posição da carótida do modelo contra o lúmen com contraste (teste opcional
`SURGIPLAN_HN_DICOM=dir1,dir2 npx vitest run tests/calibration-real.test.ts -t pescoço`):

| TAC | Marcos encontrados | Erro LOO dos marcos | Carótida comum: erro mediano (dta / esq) | σ do modelo |
|---|---|---|---|---|
| 1 (pescoço em flexão, 1,3 mm) | 15 | 18 mm | 11 / 10 mm | 10 mm |
| 2 (ombros altos, pescoço curto, 1,2 mm) | 11 | 29 mm | 16 / 19 mm | 15 mm |

O que foi preciso para TAC reais: deteção da face apagada (o mento só é usado se não estiver junto dela; o hioide é
procurado de forma independente), face anterior das vértebras pelo critério corpo + canal + lâmina (o osso esponjoso
fica abaixo do limiar «osso»), pele lateral no terço anterior (nunca nos ombros), traqueia seguida a partir de várias
sementes (TAC que acabam na carina) e a pesquisa da subclávia aberrante só com componentes compactas que não tocam
osso cortical. **Incerteza calibrada**: sem vasos da imagem, o erro real da carótida ficou ≈ 0,45 × o erro LOO dos
marcos acima do termo do atlas, pelo que a incerteza das estruturas do atlas é somada em quadratura com esse termo
(`CALIB_LOO_K`); o teste verifica que o erro mediano medido fica abaixo de 1,5 σ. Com a IA (vasos segmentados como
âncoras) o erro é muito menor; n = 2 é pouco — o registo de exatidão serve para continuar a calibrar localmente.

### Reconstrução

- **Análise do defeito** das ressecções simuladas: volume, pele (área e dimensões), forro mucoso, osso (comprimento
  do segmento), defeito transfixivo; **sugestões** de reconstrução (livre e pediculada) com justificação.
- **Vasos recetores**: distância do defeito a cada artéria/veia segmentada e comprimento de pedículo necessário,
  comparado com o de cada retalho livre (antebraço radial, ALT, fíbula, escápula, crista ilíaca, grande dorsal, reto
  abdominal, sural medial — valores de referência editáveis).
- **Retalhos pediculados**: grande peitoral, supraclavicular, submentoniano, deltopeitoral, trapézio inferior,
  temporal, fáscia temporoparietal, frontal paramediano, nasogeniano, grande dorsal. Pivô automático (clavícula,
  fossa supraclavicular, a. facial no bordo mandibular) ou por clique; **arco de rotação** calculado por geodésica
  sobre a pele, com a zona alcançável a verde, o fim do pedículo a amarelo, a distância necessária vs disponível e
  o desenho da ilha (distância do bordo distal ao pivô e dimensões).
- **Preencher defeito**: aplica o retalho ao modelo (com ilha cutânea).
- **Molde em espelho**: o plano médio-sagital é ajustado à anatomia pré-operatória (posição, rotação e inclinação, por
  minimização da distância entre a superfície óssea e o seu espelho) e o lado saudável é copiado para o lado do
  defeito, numa esfera à volta do ponto clicado. Mostra o molde e a parte em falta (cm³); guarda como estrutura
  (DICOM SEG/RTSTRUCT) e exporta STL. Também atualiza o plano usado na "reconstrução por espelho" da ferramenta Região.
- **Implantes dentários**: na mandíbula nativa ou na reconstrução. Eixo inicial perpendicular à crista com peso
  ajustável do eixo protético; inclinações vestíbulo-lingual e mesio-distal, diâmetro e comprimento. Verificações por
  implante: fração dentro do osso (a medular da fíbula conta como osso), espessura mínima de osso à volta (≥ 1,5 mm),
  ápex, distância ao nervo/estruturas críticas, distância entre implantes (≥ 3 mm) e dose de radioterapia (se houver
  RTDOSE: ≥ 50 Gy assinala risco de osteorradionecrose). **Guia de perfuração** (STL): concha sobre a crista com mangas
  de 5 mm alinhadas com cada eixo.

### Panorâmica da mandíbula

- Reformatação curva ao longo da arcada (tipo ortopantomografia): a arcada é encontrada na mandíbula segmentada
  (IA ou estrutura "Mandíbula") ou marcada à mão. Espessura do corte, deslocamento vestibular/lingual, média ou MIP,
  janela de osso ou partes moles, escala de 10 mm.
- Sobreposições: estruturas (tumor, nervo…), osso ressecado pelo plano (vermelho), reconstrução (laranja), traço das
  osteotomias e implantes (cor pelo estado). Clicar na imagem posiciona os cortes 2D nesse ponto; exporta PNG.

### Integração hospitalar

- **PACS por DICOMweb** (QIDO-RS/WADO-RS/STOW-RS): pesquisar por ID, nome ou nº de acesso, abrir uma série e enviar
  os resultados para o mesmo estudo. Testado com Orthanc/dcm4chee-like simulados; o PACS tem de permitir CORS.
- **DICOM SEG** e **RTSTRUCT** com o mesmo doente, estudo e Frame of Reference da TAC original — abrem no PACS, nos
  sistemas de planeamento de radioterapia e de navegação. Os contornos do RTSTRUCT ficam nos cortes da TAC original e
  referenciam as respetivas instâncias. Validados com pydicom/highdicom numa TAC real.
- **Relatório** para a consulta de grupo (imprimir/PDF): doente, exame, imagens 3D, estruturas, oncologia,
  reconstrução, via aérea e registo do plano.

### Bloco operatório, realidade aumentada e doente

- **Modo bloco**: ecrã inteiro com o plano passo a passo; o modelo mostra o estado depois de cada passo. Avança com
  →/PageDown (pedal ou apresentador sem fios).
- **RA com câmara** (tablet/portátil): vídeo com o modelo sobreposto; alinhamento manual e **por pontos**
  (≥ 4 com a óptica estimada; ≥ 6 estima também a óptica por DLT), com erro de reprojeção.
- **RA imersiva / RV** (WebXR): modelo à escala real à frente do utilizador (Android/Chrome, capacetes).
- **Registo para navegação**: pares de pontos modelo ↔ sistema de navegação, matriz de transformação, FRE por ponto e
  TRE estimado (Fitzpatrick).
- **Vista do doente**: linguagem simples, antes/depois e passo a passo, e **folheto** imprimível com as imagens e
  espaço para perguntas.
- **Comandos de voz** (mãos livres, no modo bloco): "seguinte", "voltar", "início", "fim", "rodar
  esquerda/direita/cima/baixo", "aproximar", "afastar", "vista de frente / lateral direita / de cima", "mostrar/esconder
  osso, pele, carótida…", "realista", "cores", "repor", "sair". Português ou inglês (segue o idioma da interface).
  Usa o reconhecimento de voz do navegador (Safari, Chrome, Edge); em alguns navegadores o áudio é processado pelo
  serviço do fabricante.
- **Resultado pós-operatório**: abre a TAC pós-operatória, alinha-a com a pré-operatória (informação mútua) e compara
  a superfície óssea planeada com o osso real: mapa de cores (± mm) no 3D e tabela com desvio médio, RMS, P95,
  máximo, % ≤ 2 mm e sinal, para toda a zona operada, reconstrução vs osso nativo, cada osteotomia e cada segmento de
  fíbula; Dice volumétrico; e a posição real de cada implante (plataforma, ápex, ângulo e profundidade). Vai para o
  relatório.

### Comparar planos (A/B)

- Guarda o plano atual como A ou B (com miniatura 3D) e compara: tecido removido por tipo, reconstrução, estruturas
  críticas e outras estruturas atingidas, fíbula, implantes e molde. O melhor valor fica a verde; "Voltar ao A/B"
  repõe esse plano. A comparação vai para o relatório.

### Aspeto realista (3D)

- Botão **Realista** na barra de vistas (a escolha fica guardada; a vista do doente liga-o automaticamente):
  materiais físicos, luz de ambiente (HDR), tons de pele com dispersão sob a superfície, sombras suaves e oclusão
  ambiente (GTAO, respeita os cortes).
- **Texturas procedimentais por tecido**, calculadas no shader a partir da posição em mm (não precisam de UV e
  ficam presas à anatomia, também nos cortes): pele com pigmentação, rubor e poros; gordura em lóbulos com septos;
  músculo com fibras e feixes; osso marfim com poros; mucosa rosada húmida; estruturas com a sua cor e brilho.
- Durante a rotação a oclusão ambiente é suspensa para manter a fluidez; o fotograma final é completo.
- O modo **atlas** (cores por tecido) continua a ser o mais claro para planear — o realista é para explicar e ensinar.

### Renderização cinemática

- Botão **Cinemático**: traçado de caminhos (path tracing) Monte Carlo diretamente sobre o volume da TAC, no
  navegador (WebGL2), com sombras suaves, luz de ambiente e ressaltos de luz; a imagem vai ficando mais limpa com
  as amostras acumuladas (contador na barra) e pára no limite da qualidade escolhida.
- Visualizações: **Tecidos** (pele, gordura, músculo, osso com cores realistas), **Osso** e **Partes moles
  transparentes** (osso opaco com as estruturas visíveis por dentro).
- Respeita as camadas visíveis/opacidade, os planos de corte e as edições cirúrgicas (incisões, ressecções,
  desfazer). Estruturas, placas, guias, isodoses e anotações (malhas) aparecem com profundidade correta.
- Ajustes de luz, exposição e qualidade; **Guardar imagem** (PNG) para o folheto do doente ou apresentações.
- Precisa de placa gráfica: num portátil com gráfica integrada a imagem limpa pode demorar dezenas de segundos;
  durante a rotação usa resolução reduzida e 1 ressalto.

### Fusão de imagem e radioterapia

- **2.ª série** (RM, PET, outra TAC — pasta, ficheiros ou PACS com "abrir como 2.ª série"): se partilhar o
  referencial DICOM (ex.: PET/TC) fica alinhada diretamente; caso contrário faz-se **registo rígido automático por
  informação mútua normalizada** (multirresolução), com ajuste manual de rotação/translação e valor NMI.
- Sobreposição nas vistas 2D (cinzento, quente, arco-íris) com opacidade e janela; valor da 2.ª série no cursor.
- **PET**: conversão para **SUV** (peso, dose injetada, correção de decaimento) e segmentação do volume metabólico
  (41 % do SUVmáx ou SUV absoluto) → SUVmáx/médio/pico, **MTV** e **TLG**; cria uma estrutura.
- **RTDOSE**: importação da dose (grelha, escala, offsets), sobreposição colorida, **isodose 3D**, tabela por
  estrutura (Dmín/média/máx, D2cc, V30–V70) e **DVH** cumulativo; alerta de risco de osteorradionecrose na mandíbula
  (≥ 60 Gy). Se a dose estiver no referencial da 2.ª série (TAC de planeamento), usa o registo calculado.
- **Registo deformável**, **soma de doses** e **EQD2**: ver «Acrescentos» acima.

## Arquitetura

```
src/core/dicom.ts         leitura DICOM (dicom-parser) e reamostragem isotrópica LPS
src/core/imageStack.ts    importação de cortes JPEG/PNG (geometria e janela indicadas pelo utilizador)
src/core/segmentation.ts  segmentação: maior componente, fecho morfológico, exterior, profundidade, tecidos
src/core/surfaceNets.ts   extração de isosuperfície (Surface Nets) + suavização de Taubin
src/core/meshing.ts       malhas por tecido e superfície corporal colorida por tecido
src/core/codecs.ts        descodificadores DICOM comprimidos (RLE, JPEG, JPEG-LS, JPEG 2000)
src/core/edits.ts         incisão, região (dissecção/ressecção/espelho), seleção por raio, desfazer
src/core/structures.ts    estruturas nomeadas: NIfTI, crescimento de região, distâncias e alertas críticos
src/core/flaps.ts         retalhos locais: desenhos, rede elástica (PBD), suturas, mapa de tensão
src/core/fibula.ts        planeamento de fíbula: cadeia de segmentos, cunhas, guia de corte, STL
src/core/mandible.ts      osteotomias, ressecção segmentar, guias de corte mandibulares, placa, voxelização
src/core/planFile.ts      ficheiro .surgiplan (gzip + JSON + blocos RLE)
src/core/airway.ts        relatório de via aérea e traqueotomia
src/core/lymph.ts         candidatos a adenopatias e níveis ganglionares
src/core/oncology.ts      margens, ressecção em bloco, tumor × mandíbula, níveis do esvaziamento, nervos
src/core/reconstruction.ts defeito, catálogo de retalhos, geodésicas, arco de rotação, vasos recetores
src/core/dicomExport.ts   escritor DICOM: SEG e RTSTRUCT
src/core/dicomweb.ts      cliente DICOMweb (QIDO/WADO/STOW)
src/core/registration.ts  registo rígido por pontos, FRE/TRE, pose da câmara (DLT, PnP)
src/core/fusion.ts        registo por informação mútua, reamostragem, SUV e segmentação metabólica
src/core/rtdose.ts        leitura RTDOSE, dose na grelha da TAC, DVH, estatísticas, soma e EQD2
src/core/deformable.ts    registo deformável (MIND + demons simétrico)
src/core/dicomImport.ts   importação de RTSTRUCT e DICOM SEG
src/core/jpegExtended.ts  descodificador JPEG 8/12 bits (Baseline/Extended)
src/core/fibulaCT.ts      fíbula e perfurantes na TAC da perna
src/core/engrave.ts       fonte de traços para gravar texto nos guias
src/core/cleanup.ts       limpeza das estruturas (ilhas e buracos)
src/core/neckAtlas.ts     modelo anatómico do pescoço: atlas, marcos, thin-plate spline, relações, incerteza
src/core/neckModelPlus.ts estruturas em risco no plano, níveis e espaços fasciais pelo modelo, registo de exatidão
src/core/symmetry.ts      plano médio-sagital ajustado e molde em espelho
src/core/panoramic.ts     arcada e reformatação panorâmica da mandíbula
src/core/implant.ts       implantes: eixo, verificações, guia de perfuração
src/core/postop.ts        comparação plano × TAC pós-operatória e posição real dos implantes
src/core/planCompare.ts   métricas e comparação de planos A/B
src/core/voice.ts         interpretação dos comandos de voz
src/ai/                   manifesto, pré-processamento e janela deslizante (nnU-Net) para ONNX
tools/export_nnunet_onnx.py  exportação de modelos nnU-Net / TotalSegmentator para ONNX
src/core/phantom.ts       fantoma sintético de cabeça e pescoço (HU) para demonstração/testes
src/worker/               processamento pesado num Web Worker (UI sempre fluida)
src/viewer/               cena 3D (three.js) e vistas 2D; realism.ts: materiais realistas; cinematic.ts: path tracing do volume
src/ui/shell.ts           moldura da interface: etapas, barra superior, ecrã inicial, ajuda
src/ui/tour.ts            visita guiada
src/i18n/                 idioma (dicionário pt → en aplicado ao DOM)
src/core/autosave.ts      gravação automática (IndexedDB)
src/core/accuracy.ts      incerteza das medições
src/pwa/                  service worker (offline + isolamento de origem)
src/ui/                   painéis: retalhos, fíbula, mandíbula, IA, via aérea, oncologia, reconstrução, hospital, bloco/RA/doente, fusão/dose
scripts/                  testes de fumo no browser (Playwright)
tests/                    testes unitários (vitest) e fixtures DICOM comprimidas
```

Todo o processamento é feito sobre um **volume de etiquetas** (um tecido por voxel). As ferramentas
cirúrgicas alteram esse volume (com histórico reversível) e as malhas são regeneradas — isto garante
que um corte expõe sempre os planos reais da imagem do doente.

## Limitações atuais e próximos passos

- **Calibração com TAC reais**: os limiares e parâmetros novos (fíbula/perfurantes na TAC da perna, registo
  deformável, limpeza da IA) foram afinados em fantomas sintéticos. Falta validá-los em casos reais anonimizados —
  `tests/calibration-real.test.ts` corre automaticamente quando se indicam pastas DICOM nas variáveis
  `SURGIPLAN_LEG_DICOM`, `SURGIPLAN_RT_DICOM` (TAC + RTSTRUCT/SEG) e mostra os valores medidos para comparar.
- IA: a região é escolhida por intervalo axial (o TotalSegmentator recorta automaticamente com outro modelo); os
  ficheiros dos modelos têm de ser gerados/fornecidos; em CPU, o conjunto completo numa região grande demora dezenas
  de minutos.
- Adenopatias: deteção por critérios de imagem (não é IA treinada) — sensível a gânglios em contacto com músculos não
  segmentados e a cortes espessos; os níveis são aproximados e dependem dos marcos disponíveis.
- Mandíbula e fíbula: a espessura e os furos dos guias são fixos por defeito (3 mm, Ø 1,8 mm); a placa é um gabarito
  de moldagem (não substitui o desenho do fabricante). Na TAC da perna, a fíbula é medida como secção equivalente
  (o planeamento usa o diâmetro médio) e as perfurantes só são detetadas com contraste (angio-TC); confirmar com Doppler.
- DICOM: JPEG progressivo/aritmético e JPEG a cores não suportados; o JPEG Extended é só em tons de cinzento.
- Fusão: o registo deformável é regularizado (deslocamento ≤ 20 mm) e pode falhar em grandes alterações anatómicas
  (pós-operatório extenso); confirmar sempre visualmente. Dose: só grelhas RTDOSE não comprimidas; a EQD2 usa o
  modelo linear-quadrático sem correção de tempo nem de reparação entre tratamentos.
- Oncologia/reconstrução: os níveis e trajetos nervosos são aproximações geométricas; o alcance dos retalhos
  pediculados é um modelo simples (pedículo + ilha medidos a partir do pivô) e os valores do catálogo são referências
  da literatura — confirmar sempre clinicamente (Doppler/angio-TC).
- RA/navegação: a RA por câmara é uma sobreposição visual (sem seguimento contínuo da cabeça) e o registo por pontos
  serve sistemas externos; **não é um dispositivo de navegação certificado**.
- Retalhos locais: modelo 2D no plano tangente (válido para retalhos pequenos em zonas pouco curvas); a curva J,
  as RSTL e o descolamento usam parâmetros médios (não medidos no doente) e não considera espessura nem perfusão —
  serve para **comparar desenhos**, não para prever necrose. Faltam retalhos regionais grandes (ex.: cervicofacial).
- Modelo anatómico: o atlas é uma referência média construída a partir de relações anatómicas descritas (não de um
  doente real); as variantes (recorrente não recorrente, trajeto do marginal, paratiroides inferiores) não são
  previstas. Sem estruturas segmentadas a ancorá-lo a incerteza é grande (10–20 mm na carótida em 2 TAC reais sem IA).
  A validação real cobre só a carótida (visível com contraste) e 2 doentes; os nervos não são visíveis na TAC e o seu
  erro real só pode vir do registo de exatidão intraoperatório. Os ramos da carótida externa precisam de angio-TAC em
  fase arterial e de cortes finos (≤ 1 mm); não foi possível testá-los em angio-TAC real (só em fantoma).
- Tampas dos cortes: não aparecem no modo cinemático (path tracing), que já mostra o volume cortado cheio.
