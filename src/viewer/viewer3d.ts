import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { patchTissueMaterial, realUniform } from './realism';
import { CinematicRenderer } from './cinematic';
import type { Volume } from '../core/volume';
import type { MeshData } from '../core/surfaceNets';
import type { Vec3 } from '../core/volume';
/** Descrição de uma malha: tecido (id 1..6) ou estrutura (id 1000+n). */
export interface MeshDef {
  id: number;
  key: string;
  color: string;
  opacity: number;
  visible: boolean;
  /** código usado nas cores por vértice da superfície corporal (por omissão = id) */
  paletteCode?: number;
}
type LabelDef = MeshDef;

/**
 * Cena 3D. As malhas estão em mm no referencial LPS dentro de `patient`,
 * que é rodado para que o superior fique para cima (+Y) e a face para a câmara (+Z).
 */
export class Viewer3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly patient = new THREE.Group();
  readonly overlay = new THREE.Group();
  private meshes = new Map<number, THREE.Mesh>();
  private materials = new Map<number, THREE.MeshPhysicalMaterial>();
  private clipPlanes: THREE.Plane[] = [];
  /** tampas dos cortes (secção de cada malha opaca preenchida com a sua cor), por stencil */
  private caps = new THREE.Group();
  private capsDirty = false;
  private localClip: { n: THREE.Vector3; p: THREE.Vector3 }[] = [];
  capsEnabled = true;
  private needsRender = true;
  private headLight = new THREE.DirectionalLight(0xffffff, 1.6);
  /** luz do endoscópio (só no modo de endoscopia virtual) */
  private endoLight = new THREE.PointLight(0xfff1e6, 0, 0, 0);
  /** cores atuais de cada tecido (para a superfície corporal colorida por vértice) */
  private palette = new Map<number, THREE.Color>();
  private vertexLabels = new Map<number, Uint8Array>();
  private hemi = new THREE.HemisphereLight(0xffffff, 0x404050, 0.9);
  private ambient = new THREE.AmbientLight(0xffffff, 0.15);
  private lightTarget = new THREE.Object3D();
  private composer: EffectComposer | null = null;
  private envMap: THREE.Texture | null = null;
  private transparentBg = false;
  private background = new THREE.Color(0x14181f);
  /** a rodar/aproximar: no modo realista salta a oclusão ambiente para manter a fluidez */
  private interacting = false;
  /** modo realista: materiais físicos com texturas procedimentais, luz de ambiente, sombras e oclusão ambiente */
  realistic = false;
  /** renderização cinemática (path tracing do volume) */
  readonly cine: CinematicRenderer;
  cinematic = false;
  /** chamado quando o modo cinemático muda ou progride (amostras acumuladas) */
  onCinematic: ((on: boolean, spp: number, max: number) => void) | null = null;
  /** chamado quando o modo realista muda (para atualizar a interface) */
  onRealistic: ((on: boolean) => void) | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0x14181f);
    container.appendChild(this.renderer.domElement);
    this.cine = new CinematicRenderer(this.renderer);

    this.camera = new THREE.PerspectiveCamera(35, 1, 5, 5000);
    this.camera.position.set(0, 0, 700);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.addEventListener('change', () => (this.needsRender = true));
    this.controls.addEventListener('start', () => (this.interacting = true));
    this.controls.addEventListener('end', () => {
      this.interacting = false;
      // fotograma final com qualidade completa quando o movimento (com inércia) termina
      setTimeout(() => (this.needsRender = true), 250);
    });

    // LPS → cena: x mantém-se (esquerda do doente à direita do ecrã, vista de frente),
    // z (superior) → +Y, y (posterior) → −Z (anterior para a câmara)
    this.patient.matrixAutoUpdate = false;
    this.patient.matrix.set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
    this.patient.add(this.overlay);
    this.caps.userData.cap = true;
    this.patient.add(this.caps);
    this.scene.add(this.patient);

    this.scene.add(this.hemi);
    this.scene.add(this.ambient);
    this.camera.add(this.headLight);
    this.endoLight.visible = false; // só no modo de endoscopia (luzes invisíveis não entram nos shaders)
    this.camera.add(this.endoLight);
    this.headLight.position.set(150, 250, 0);
    this.scene.add(this.lightTarget);
    this.headLight.target = this.lightTarget;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene.add(this.camera);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.renderer.xr.isPresenting) return;
      if (this.ext) this.applyExternal();
      else if (!this.endo) this.controls.update();
      if (this.needsRender) {
        this.needsRender = false;
        this.draw();
      }
    };
    loop();
  }

  requestRender() {
    this.needsRender = true;
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composer) {
      const pr = this.renderer.getPixelRatio();
      this.composer.setSize(w, h);
      (this.composer.passes[1] as GTAOPass).setSize(w * pr, h * pr);
    }
    this.needsRender = true;
  }

  /** Desenha um fotograma (com pós-processamento no modo realista). */
  private draw() {
    if (this.capsDirty) this.rebuildCaps();
    if (this.cinematic && !this.ext && !this.endo && !this.transparentBg && this.cine.ready) {
      this.caps.visible = false;
      this.drawCinematic();
      this.caps.visible = true;
      return;
    }
    this.lightTarget.position.copy(this.controls.target);
    if (this.realistic) this.fitShadow();
    this.scene.background = this.realistic && !this.transparentBg ? this.background : null;
    if (this.realistic && this.composer && !this.transparentBg && !this.ext && !this.interacting) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  /** Volume por path tracing + malhas que não são tecidos (estruturas, placas, guias, anotações) por cima, com profundidade. */
  private drawCinematic() {
    this.camera.updateMatrixWorld();
    this.cine.render(this.camera, this.patient.matrix, this.interacting);
    const hidden: THREE.Object3D[] = [];
    for (const m of this.meshes.values()) if (m.visible && m.name !== 'struct') {
      m.visible = false;
      hidden.push(m);
    }
    const bg = this.scene.background, auto = this.renderer.autoClear, tm = this.renderer.toneMapping, sh = this.renderer.shadowMap.enabled;
    this.scene.background = null;
    this.renderer.autoClear = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = false;
    this.renderer.render(this.scene, this.camera);
    this.renderer.autoClear = auto;
    this.renderer.toneMapping = tm;
    this.renderer.shadowMap.enabled = sh;
    this.scene.background = bg;
    for (const m of hidden) m.visible = true;
    this.onCinematic?.(true, this.cine.spp, this.cine.maxSpp);
    // continua a acumular amostras até ao limite
    if (!this.cine.done) this.needsRender = true;
  }

  /** Liga/desliga a renderização cinemática. */
  setCinematic(on: boolean) {
    this.cinematic = on;
    this.cine.reset();
    this.needsRender = true;
    this.onCinematic?.(on, 0, this.cine.maxSpp);
  }

  /** Dados para a renderização cinemática (volume HU e etiquetas). */
  setCinematicSource(vol: Volume | null, labels: Uint8Array | null) {
    this.cine.setSource(vol, labels);
    if (this.cinematic) this.needsRender = true;
  }

  /** As etiquetas mudaram (edições cirúrgicas, desfazer). */
  cinematicLabelsChanged(labels?: Uint8Array | null) {
    this.cine.labelsChanged(labels);
    if (this.cinematic) this.needsRender = true;
  }

  /** Reinicia a acumulação (ex.: parâmetros mudaram). */
  refreshCinematic() {
    this.cine.reset();
    this.needsRender = true;
  }

  /** Ajusta a câmara de sombras da luz principal ao modelo visível. */
  private fitShadow() {
    const box = new THREE.Box3();
    for (const m of this.meshes.values()) if (m.visible) box.expandByObject(m);
    if (box.isEmpty()) return;
    const sph = box.getBoundingSphere(new THREE.Sphere());
    const sc = this.headLight.shadow.camera as THREE.OrthographicCamera;
    const r = sph.radius * 1.05;
    // a luz está presa à câmara; a sombra é calculada no seu próprio referencial, centrado no alvo
    const lp = new THREE.Vector3();
    this.headLight.getWorldPosition(lp);
    const dist = lp.distanceTo(this.lightTarget.position);
    sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r;
    sc.near = Math.max(1, dist - sph.center.distanceTo(this.lightTarget.position) - r * 1.5);
    sc.far = dist + sph.center.distanceTo(this.lightTarget.position) + r * 1.5;
    sc.updateProjectionMatrix();
  }

  /**
   * Alterna entre o modo atlas (cores por tecido, leitura rápida) e o modo realista
   * (pele, gordura, músculo, osso e mucosa com aspeto próximo do real).
   */
  setRealistic(on: boolean) {
    this.realistic = on;
    realUniform.value = on ? 1 : 0;
    const r = this.renderer;
    r.toneMapping = on ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    r.toneMappingExposure = on ? 0.95 : 1;
    r.shadowMap.enabled = on;
    if (on && !this.envMap) {
      const pm = new THREE.PMREMGenerator(r);
      this.envMap = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      pm.dispose();
    }
    this.scene.environment = on ? this.envMap : null;
    this.scene.environmentIntensity = 0.5;
    this.hemi.intensity = on ? 0.35 : 0.9;
    this.ambient.intensity = on ? 0.05 : 0.15;
    this.headLight.intensity = on ? 2.4 : 1.6;
    this.headLight.castShadow = on;
    this.headLight.shadow.mapSize.set(2048, 2048);
    this.headLight.shadow.bias = -0.0004;
    this.headLight.shadow.normalBias = 0.6;
    this.headLight.shadow.radius = 3;
    for (const m of this.meshes.values()) {
      m.castShadow = on && !(m.material as THREE.Material).transparent;
      m.receiveShadow = on;
    }
    for (const mat of this.materials.values()) this.applyRealism(mat);
    this.onRealistic?.(on);
    if (on && !this.composer) {
      const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1, pr = r.getPixelRatio();
      // alvo com stencil (tampas dos cortes)
      const c = new EffectComposer(r, new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, stencilBuffer: true }));
      c.addPass(new RenderPass(this.scene, this.camera));
      const ao = new SurgiAOPass(this.scene, this.camera, w * pr, h * pr, this.overlay);
      ao.updateGtaoMaterial({ radius: 9, distanceExponent: 1.5, thickness: 6, scale: 1, samples: 16, distanceFallOff: 1 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
      ao.blendIntensity = 0.9;
      // as zonas cortadas também têm de ser cortadas no cálculo da oclusão
      ao.normalMaterial.clippingPlanes = this.clipPlanes;
      ao.normalMaterial.side = THREE.DoubleSide;
      c.addPass(ao);
      c.addPass(new OutputPass());
      c.setSize(w, h);
      this.composer = c;
    }
    this.needsRender = true;
  }

  private applyRealism(mat: THREE.MeshPhysicalMaterial) {
    const on = this.realistic;
    // verniz e brilho aveludado ligam os "defines" do shader; a intensidade por tecido é dada no shader
    mat.clearcoat = on ? 1 : 0;
    mat.clearcoatRoughness = 0.18;
    mat.sheen = on ? 0.35 : 0;
    mat.sheenRoughness = 0.6;
    mat.sheenColor.set(0xd08070);
    mat.envMapIntensity = 1;
    mat.needsUpdate = true;
  }

  /** Converte um ponto LPS (mm) em coordenadas da cena. */
  toScene(p: Vec3): THREE.Vector3 {
    return new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(this.patient.matrix);
  }

  /** Enquadra a câmara num volume (caixa LPS). */
  frame(lo: Vec3, hi: Vec3) {
    const c = this.toScene([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]);
    const r = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
    this.controls.target.copy(c);
    this.setView('anterior', r);
  }

  setView(view: 'anterior' | 'lateral-d' | 'lateral-e' | 'superior' | 'posterior' | 'oblíqua', radius?: number) {
    const r = radius ?? this.camera.position.distanceTo(this.controls.target);
    const dist = radius ? r / Math.sin((this.camera.fov * Math.PI) / 360) : r;
    const dirs: Record<string, [number, number, number]> = {
      anterior: [0, 0, 1],
      posterior: [0, 0, -1],
      'lateral-d': [-1, 0, 0],
      'lateral-e': [1, 0, 0],
      superior: [0, 1, 0.001],
      'oblíqua': [-0.7, 0.25, 0.7],
    };
    const d = new THREE.Vector3(...dirs[view]).normalize();
    this.camera.position.copy(this.controls.target).addScaledVector(d, dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.needsRender = true;
  }

  /** Roda a câmara à volta do alvo (graus): azimute (esquerda/direita) e elevação. */
  orbit(dAzDeg: number, dElDeg = 0) {
    const t = this.controls.target;
    const off = this.camera.position.clone().sub(t);
    const up = this.camera.up.clone().normalize();
    off.applyAxisAngle(up, (dAzDeg * Math.PI) / 180);
    const right = new THREE.Vector3().crossVectors(off, up).normalize();
    const cand = off.clone().applyAxisAngle(right, (dElDeg * Math.PI) / 180);
    if (Math.abs(cand.clone().normalize().dot(up)) < 0.98) off.copy(cand);
    this.camera.position.copy(t).add(off);
    this.camera.lookAt(t);
    this.controls.update();
    this.needsRender = true;
  }

  /** Aproxima (factor < 1) ou afasta (> 1) a câmara do alvo. */
  dolly(factor: number) {
    const t = this.controls.target;
    const off = this.camera.position.clone().sub(t).multiplyScalar(factor);
    if (off.length() < 40 || off.length() > 4000) return;
    this.camera.position.copy(t).add(off);
    this.controls.update();
    this.needsRender = true;
  }

  setPalette(defs: LabelDef[]) {
    for (const d of defs) this.palette.set(d.paletteCode ?? d.id, new THREE.Color(d.color));
    this.recolor();
  }

  private recolor() {
    for (const [id, vl] of this.vertexLabels) {
      const m = this.meshes.get(id);
      if (!m) continue;
      const attr = m.geometry.getAttribute('color') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const fallback = new THREE.Color(0xffffff);
      for (let v = 0; v < vl.length; v++) {
        const c = this.palette.get(vl[v]) ?? fallback;
        arr[v * 3] = c.r;
        arr[v * 3 + 1] = c.g;
        arr[v * 3 + 2] = c.b;
      }
      attr.needsUpdate = true;
    }
    this.needsRender = true;
  }

  setMesh(def: LabelDef, data: MeshData, vertexLabels?: Uint8Array) {
    const old = this.meshes.get(def.id);
    if (old) {
      old.geometry.dispose();
      this.patient.remove(old);
      this.meshes.delete(def.id);
    }
    if (!data.indices.length) {
      this.needsRender = true;
      return;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    g.setIndex(new THREE.BufferAttribute(data.indices, 1));
    if (vertexLabels) {
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(data.positions.length), 3));
      const ta = new Float32Array(vertexLabels.length * 3), tb = new Float32Array(vertexLabels.length * 3);
      for (let v = 0; v < vertexLabels.length; v++) {
        const t = vertexLabels[v];
        if (t >= 1 && t <= 3) ta[v * 3 + t - 1] = 1;
        else if (t >= 4 && t <= 6) tb[v * 3 + t - 4] = 1;
      }
      g.setAttribute('tissueA', new THREE.BufferAttribute(ta, 3));
      g.setAttribute('tissueB', new THREE.BufferAttribute(tb, 3));
      this.vertexLabels.set(def.id, vertexLabels);
    } else {
      this.vertexLabels.delete(def.id);
    }
    g.computeBoundingSphere();
    let mat = this.materials.get(def.id);
    if (!mat) {
      mat = new THREE.MeshPhysicalMaterial({
        color: def.color,
        roughness: def.key === 'bone' ? 0.75 : 0.55,
        metalness: 0.0,
        side: THREE.DoubleSide,
      });
      // estruturas: ligeiramente à frente, para ganharem à superfície corporal quando expostas
      patchTissueMaterial(mat, {
        biasMm: 0.35,
        frontBiasMm: def.key === 'struct' ? 0.3 : 0,
        tissue: vertexLabels ? 'vertex' : def.key === 'struct' || def.id > 6 ? 0 : def.id,
      });
      this.applyRealism(mat);
      this.materials.set(def.id, mat);
    }
    mat.vertexColors = !!vertexLabels;
    this.applyMaterial(def, mat);
    if (def.key !== 'struct' && def.id <= 6) this.cine.setTissue(def.id, { visible: def.visible, opacity: def.opacity });
    const m = new THREE.Mesh(g, mat);
    m.name = def.key;
    m.renderOrder = def.opacity < 1 ? 10 : 0;
    m.castShadow = this.realistic && def.opacity >= 0.999;
    m.receiveShadow = this.realistic;
    m.visible = def.visible;
    this.meshes.set(def.id, m);
    this.patient.add(m);
    this.capsDirty = true;
    if (vertexLabels) this.recolor();
    this.needsRender = true;
  }

  private applyMaterial(def: LabelDef, mat: THREE.MeshPhysicalMaterial) {
    mat.color.set(mat.vertexColors ? '#ffffff' : def.color);
    mat.opacity = def.opacity;
    mat.transparent = def.opacity < 0.999;
    mat.depthWrite = def.opacity >= 0.999;
    mat.clippingPlanes = this.clipPlanes;
    mat.clipShadows = true;
    mat.needsUpdate = true;
  }

  updateLabel(def: LabelDef) {
    const code = def.paletteCode ?? def.id;
    const prev = this.palette.get(code);
    if (!prev || prev.getHexString() !== new THREE.Color(def.color).getHexString()) {
      this.palette.set(code, new THREE.Color(def.color));
      this.recolor();
    }
    const mat = this.materials.get(def.id);
    if (mat) this.applyMaterial(def, mat);
    if (def.key !== 'struct' && def.id <= 6) {
      this.cine.setTissue(def.id, { visible: def.visible, opacity: def.opacity });
      if (this.cinematic) this.needsRender = true;
    }
    const m = this.meshes.get(def.id);
    if (m) {
      m.visible = def.visible;
      m.renderOrder = def.opacity < 1 ? 10 : 0;
    }
    this.capsDirty = true;
    this.needsRender = true;
  }

  clearMeshes(filter: (id: number) => boolean = () => true) {
    for (const [id, m] of [...this.meshes]) {
      if (!filter(id)) continue;
      m.geometry.dispose();
      this.patient.remove(m);
      this.meshes.delete(id);
      this.vertexLabels.delete(id);
    }
    this.capsDirty = true;
    this.needsRender = true;
  }

  removeMesh(id: number) {
    this.clearMeshes((x) => x === id);
  }

  /** Dados (posições, normais, índices) de uma malha já carregada. */
  getMeshData(id: number): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
    const m = this.meshes.get(id);
    if (!m) return null;
    const g = m.geometry;
    const idx = (g.userData.fullIndex as Uint32Array | undefined) ?? (g.getIndex()!.array as Uint32Array);
    return {
      positions: g.getAttribute('position').array as Float32Array,
      normals: g.getAttribute('normal').array as Float32Array,
      indices: idx,
    };
  }

  /** Esconde os triângulos de uma malha que tocam os vértices dados (null = mostra tudo). */
  hideVertices(id: number, verts: Uint32Array | null) {
    const m = this.meshes.get(id);
    if (!m) return;
    const g = m.geometry;
    if (!g.userData.fullIndex) g.userData.fullIndex = (g.getIndex()!.array as Uint32Array).slice();
    const full = g.userData.fullIndex as Uint32Array;
    if (!verts) {
      g.setIndex(new THREE.BufferAttribute(full, 1));
    } else {
      const hide = new Uint8Array(g.getAttribute('position').count);
      for (const v of verts) hide[v] = 1;
      const keep: number[] = [];
      for (let t = 0; t < full.length; t += 3)
        if (!hide[full[t]] && !hide[full[t + 1]] && !hide[full[t + 2]]) keep.push(full[t], full[t + 1], full[t + 2]);
      g.setIndex(new THREE.BufferAttribute(Uint32Array.from(keep), 1));
    }
    this.needsRender = true;
  }

  private flapMesh: THREE.Mesh | null = null;
  /** Malha da pele deformada pelo retalho (cores por vértice). positions = null remove-a. */
  setFlapMesh(positions: Float32Array | null, indices?: Uint32Array, colors?: Float32Array) {
    if (this.flapMesh) {
      this.flapMesh.geometry.dispose();
      this.patient.remove(this.flapMesh);
      this.flapMesh = null;
    }
    if (!positions || !indices || !colors) {
      this.needsRender = true;
      return;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide });
    mat.clippingPlanes = this.clipPlanes;
    patchBackfaceBias(mat, 0.35, 0.6);
    this.flapMesh = new THREE.Mesh(g, mat);
    this.flapMesh.name = 'flap';
    this.patient.add(this.flapMesh);
    this.needsRender = true;
  }

  updateFlapMesh(positions: Float32Array, colors?: Float32Array) {
    if (!this.flapMesh) return;
    const g = this.flapMesh.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).copyArray(positions).needsUpdate = true;
    if (colors) (g.getAttribute('color') as THREE.BufferAttribute).copyArray(colors).needsUpdate = true;
    g.computeVertexNormals();
    this.needsRender = true;
  }

  private customs = new Map<string, THREE.Mesh>();
  /** Malhas auxiliares (ex.: segmentos de fíbula planeados). mesh = null remove. */
  setCustomMesh(name: string, mesh: (MeshData & { colors?: Float32Array }) | null, color = '#ffffff', opacity = 1, xray = false) {
    const old = this.customs.get(name);
    if (old) {
      old.geometry.dispose();
      this.patient.remove(old);
      this.customs.delete(name);
    }
    if (mesh && mesh.indices.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
      g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      if (mesh.colors) g.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 3));
      const mat = new THREE.MeshStandardMaterial({ color: mesh.colors ? '#ffffff' : color, vertexColors: !!mesh.colors, roughness: 0.6, transparent: opacity < 1, opacity, side: THREE.DoubleSide });
      mat.clippingPlanes = this.clipPlanes;
      patchBackfaceBias(mat, 0.35, 0.2);
      if (xray) {
        // visível através dos tecidos (peças, trajetos)
        mat.depthTest = false;
        mat.depthWrite = false;
        mat.transparent = true;
      }
      const m = new THREE.Mesh(g, mat);
      m.name = name;
      if (xray) m.renderOrder = 60;
      this.customs.set(name, m);
      this.patient.add(m);
    }
    this.needsRender = true;
  }

  private isolated: Map<THREE.Object3D, boolean> | null = null;
  /** Mostra só as malhas próprias com este prefixo (ex.: endoscopia virtual); null repõe a visibilidade. */
  isolateCustom(prefix: string | null) {
    if (this.isolated) {
      for (const [o, v] of this.isolated) o.visible = v;
      this.isolated = null;
    }
    if (prefix !== null) {
      this.isolated = new Map();
      for (const o of this.patient.children) {
        this.isolated.set(o, o.visible);
        o.visible = this.customs.get(o.name) === o && o.name.startsWith(prefix);
      }
    }
    this.needsRender = true;
  }

  clearCustom(prefix: string) {
    for (const k of [...this.customs.keys()]) if (k.startsWith(prefix)) this.setCustomMesh(k, null);
  }

  /** Planos de corte em LPS: mantém os pontos com sign*(p[axis] − value) ≤ 0. */
  setClipping(planes: { axis: 0 | 1 | 2; value: number; keepBelow: boolean }[]) {
    this.cine.setClip(planes);
    this.clipPlanes.length = 0;
    this.localClip = [];
    this.capsDirty = true;
    for (const c of planes) {
      const nLocal = new THREE.Vector3(0, 0, 0);
      nLocal.setComponent(c.axis, c.keepBelow ? -1 : 1);
      const pLocal = new THREE.Vector3(0, 0, 0);
      pLocal.setComponent(c.axis, c.value);
      this.localClip.push({ n: nLocal.clone(), p: pLocal.clone() });
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(nLocal, pLocal);
      plane.applyMatrix4(this.patient.matrix);
      this.clipPlanes.push(plane);
    }
    for (const mat of this.materials.values()) {
      mat.clippingPlanes = this.clipPlanes;
      mat.needsUpdate = true;
    }
    this.needsRender = true;
  }

  /** Liga/desliga as tampas dos cortes. */
  setCaps(on: boolean) {
    this.capsEnabled = on;
    this.capsDirty = true;
    this.needsRender = true;
  }

  /** Número de malhas com tampa (para testes). */
  capCount(): number {
    return this.caps.children.filter((c) => c.userData.capPlane).length;
  }

  private rebuildCaps() {
    this.capsDirty = false;
    for (const c of [...this.caps.children]) {
      this.caps.remove(c);
      const m = c as THREE.Mesh;
      (m.material as THREE.Material).dispose();
      if (m.userData.capPlane) m.geometry.dispose();
    }
    if (!this.capsEnabled || !this.clipPlanes.length) return;
    let order = 1;
    const R = 4000;
    for (const [id, mesh] of this.meshes) {
      const mat = mesh.material as THREE.MeshPhysicalMaterial;
      if (!mesh.visible || mat.transparent) continue;
      const color = mat.vertexColors ? (this.palette.get(id) ?? new THREE.Color('#d9c7a5')) : mat.color;
      this.clipPlanes.forEach((plane, i) => {
        const others = this.clipPlanes.filter((_, j) => j !== i);
        const stencil = (side: THREE.Side, op: THREE.StencilOp) => {
          const m = new THREE.MeshBasicMaterial({
            side, clippingPlanes: [plane], depthWrite: false, depthTest: false, colorWrite: false,
            stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
          });
          const o = new THREE.Mesh(mesh.geometry, m);
          o.renderOrder = order;
          o.userData.cap = true;
          return o;
        };
        this.caps.add(stencil(THREE.BackSide, THREE.IncrementWrapStencilOp), stencil(THREE.FrontSide, THREE.DecrementWrapStencilOp));
        const capMat = new THREE.MeshStandardMaterial({
          color, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, clippingPlanes: others,
          stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
          stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
        });
        const cap = new THREE.Mesh(new THREE.PlaneGeometry(R, R), capMat);
        const lc = this.localClip[i];
        cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), lc.n);
        cap.position.copy(lc.p);
        cap.renderOrder = order + 1;
        cap.userData.cap = true;
        cap.userData.capPlane = id;
        cap.onAfterRender = (r) => r.clearStencil();
        this.caps.add(cap);
        order += 2;
      });
    }
  }

  /** Raio (em LPS) a partir de uma posição do rato. */
  rayFromEvent(ev: MouseEvent): { from: Vec3; dir: Vec3 } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const inv = new THREE.Matrix4().copy(this.patient.matrix).invert();
    const o = rc.ray.origin.clone().applyMatrix4(inv);
    const d = rc.ray.direction.clone().transformDirection(inv);
    return { from: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
  }

  // ---------- sobreposições (trajetos, contornos, medições) ----------

  clearOverlay() {
    for (const c of [...this.overlay.children]) {
      this.overlay.remove(c);
      (c as THREE.Mesh).geometry?.dispose?.();
    }
    this.needsRender = true;
  }

  addPolyline(pts: Vec3[], color: number, closed = false, lift: Vec3[] | null = null) {
    if (pts.length < 2) return;
    const arr: number[] = [];
    const list = closed ? [...pts, pts[0]] : pts;
    const lifts = lift ? (closed ? [...lift, lift[0]] : lift) : null;
    list.forEach((p, i) => {
      const n = lifts ? lifts[i] : [0, 0, 0];
      arr.push(p[0] + n[0] * 0.6, p[1] + n[1] * 0.6, p[2] + n[2] * 0.6);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
    line.renderOrder = 100;
    this.overlay.add(line);
    this.needsRender = true;
  }

  private hoverMark: THREE.Mesh | null = null;
  /** Marcador de pré-visualização (ex.: Apple Pencil a pairar sobre o modelo); null esconde. */
  setHover(p: Vec3 | null, color = 0xffffff) {
    if (!this.hoverMark) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1.4, 16, 10), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.85 }));
      m.renderOrder = 102;
      m.visible = false;
      this.patient.add(m);
      this.hoverMark = m;
    }
    const m = this.hoverMark;
    if (!p) {
      if (m.visible) {
        m.visible = false;
        this.needsRender = true;
      }
      return;
    }
    (m.material as THREE.MeshBasicMaterial).color.setHex(color);
    m.position.set(p[0], p[1], p[2]);
    m.visible = true;
    this.needsRender = true;
  }

  addPoints(pts: Vec3[], color: number, radius = 1.6) {
    const geo = new THREE.SphereGeometry(radius, 12, 8);
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true });
    for (const p of pts) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(p[0], p[1], p[2]);
      m.renderOrder = 101;
      this.overlay.add(m);
    }
    this.needsRender = true;
  }

  addLabel(p: Vec3, text: string, color = '#ffffff') {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font = 'bold 40px system-ui, sans-serif';
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 24;
    canvas.width = w;
    canvas.height = 60;
    ctx.font = font;
    ctx.fillStyle = 'rgba(10,14,20,0.8)';
    ctx.fillRect(0, 0, w, 60);
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 12, 31);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
    sp.scale.set((w / 60) * 7, 7, 1);
    sp.position.set(p[0], p[1], p[2]);
    sp.renderOrder = 102;
    this.overlay.add(sp);
    this.needsRender = true;
  }

  exportSTL(labelIds: number[]): Blob | null {
    const group = new THREE.Group();
    for (const id of labelIds) {
      const m = this.meshes.get(id);
      if (m) group.add(new THREE.Mesh(m.geometry));
    }
    if (!group.children.length) return null;
    // exporta em mm, referencial LPS
    const res = new STLExporter().parse(group, { binary: true }) as unknown as DataView;
    return new Blob([res.buffer as ArrayBuffer], { type: 'model/stl' });
  }

  screenshot(): string {
    this.draw();
    return this.renderer.domElement.toDataURL('image/png');
  }

  // ---------------------------------------------------------------- realidade aumentada
  private ext: { pose: ExtPose; map: { s: number; ox: number; oy: number } } | null = null;
  private savedCam: { pos: THREE.Vector3; quat: THREE.Quaternion; up: THREE.Vector3 } | null = null;

  private clearHex = 0x14181f;
  /** Cor de fundo da vista 3D (tema claro/escuro). */
  setBackground(hex: number) {
    this.clearHex = hex;
    this.background.setHex(hex);
    this.renderer.setClearColor(hex, this.transparentBg ? 0 : 1);
    this.needsRender = true;
  }

  /** Fundo transparente (vídeo da câmara por baixo do modelo). */
  setTransparent(on: boolean) {
    this.transparentBg = on;
    this.renderer.setClearColor(this.clearHex, on ? 0 : 1);
    this.needsRender = true;
  }

  /**
   * Usa uma câmara calibrada (convenção OpenCV, coordenadas LPS do doente, píxeis do vídeo).
   * map converte píxeis do vídeo em píxeis do canvas: canvas = s·vídeo + o. null repõe a câmara orbital.
   */
  setExternalCamera(pose: ExtPose | null, map?: { s: number; ox: number; oy: number }) {
    if (pose && map) {
      if (!this.ext) this.savedCam = { pos: this.camera.position.clone(), quat: this.camera.quaternion.clone(), up: this.camera.up.clone() };
      this.ext = { pose, map };
      this.controls.enabled = false;
    } else if (this.ext) {
      this.ext = null;
      this.camera.matrixAutoUpdate = true;
      if (this.savedCam) {
        this.camera.position.copy(this.savedCam.pos);
        this.camera.quaternion.copy(this.savedCam.quat);
        this.camera.up.copy(this.savedCam.up);
      }
      this.controls.enabled = true;
      this.camera.updateProjectionMatrix();
    }
    this.needsRender = true;
  }

  private applyExternal() {
    const e = this.ext!;
    const { pose: p, map } = e;
    const W = this.container.clientWidth || 1, H = this.container.clientHeight || 1;
    const fx = p.fx * map.s, fy = p.fy * map.s, cx = p.cx * map.s + map.ox, cy = p.cy * map.s + map.oy;
    const n = 10, f = 5000;
    this.camera.projectionMatrix.set(
      (2 * fx) / W, 0, 1 - (2 * cx) / W, 0,
      0, (2 * fy) / H, (2 * cy) / H - 1, 0,
      0, 0, -(f + n) / (f - n), (-2 * f * n) / (f - n),
      0, 0, -1, 0,
    );
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    const R = p.R, t = p.t;
    // LPS → câmara OpenCV → câmara OpenGL (y e z invertidos)
    const V = new THREE.Matrix4().set(R[0], R[1], R[2], t[0], -R[3], -R[4], -R[5], -t[1], -R[6], -R[7], -R[8], -t[2], 0, 0, 0, 1);
    const viewScene = V.multiply(this.patient.matrix.clone().invert());
    this.camera.matrixAutoUpdate = false;
    this.camera.matrix.copy(viewScene.invert());
    this.camera.matrixWorldNeedsUpdate = true;
    this.needsRender = true;
  }

  // ---------------------------------------------------------------- endoscopia virtual
  private endo: { pos: THREE.Vector3; quat: THREE.Quaternion; up: THREE.Vector3; fov: number; near: number; target: THREE.Vector3 } | null = null;

  /** true enquanto a câmara está em modo de endoscopia virtual */
  get endoscopeActive() {
    return !!this.endo;
  }

  /**
   * Câmara de endoscópio dentro do doente (LPS, mm): olho, ponto para onde olha e direção "para cima"
   * no ecrã (ex.: anterior). null repõe a câmara orbital.
   */
  setEndoscope(eye: [number, number, number] | null, look?: [number, number, number], up: [number, number, number] = [0, -1, 0], fovDeg = 75) {
    const cam = this.camera;
    if (eye && look) {
      if (!this.endo) this.endo = { pos: cam.position.clone(), quat: cam.quaternion.clone(), up: cam.up.clone(), fov: cam.fov, near: cam.near, target: this.controls.target.clone() };
      this.controls.enabled = false;
      cam.fov = fovDeg;
      cam.near = 0.2;
      this.endoLight.intensity = 1.3;
      this.endoLight.visible = true;
      cam.position.copy(this.toScene(eye));
      cam.up.copy(this.toScene(up)).normalize();
      cam.lookAt(this.toScene(look));
      cam.updateProjectionMatrix();
    } else if (this.endo) {
      const e = this.endo;
      this.endo = null;
      this.endoLight.intensity = 0;
      this.endoLight.visible = false;
      cam.position.copy(e.pos);
      cam.quaternion.copy(e.quat);
      cam.up.copy(e.up);
      cam.fov = e.fov;
      cam.near = e.near;
      cam.updateProjectionMatrix();
      this.controls.target.copy(e.target);
      this.controls.enabled = true;
      this.controls.update();
    }
    this.needsRender = true;
  }

  /** Pose aproximada (OpenCV, LPS) da câmara orbital atual, para iniciar o alinhamento por pontos. */
  currentPoseCV(map: { s: number; ox: number; oy: number }): ExtPose {
    this.camera.updateMatrixWorld();
    const W = this.container.clientWidth || 1, H = this.container.clientHeight || 1;
    const V = this.camera.matrixWorldInverse.clone().multiply(this.patient.matrix);
    const m = V.elements; // coluna a coluna
    const R = [m[0], m[4], m[8], -m[1], -m[5], -m[9], -m[2], -m[6], -m[10]] as ExtPose['R'];
    const t: [number, number, number] = [m[12], -m[13], -m[14]];
    const f = H / 2 / Math.tan((this.camera.fov * Math.PI) / 360);
    return { fx: f / map.s, fy: f / map.s, cx: (W / 2 - map.ox) / map.s, cy: (H / 2 - map.oy) / map.s, R, t, rms: 0 };
  }

  /** Sessão WebXR imersiva (RA no telemóvel/tablet, RV num capacete): modelo à escala real, 50 cm à frente. */
  async startXR(mode: 'immersive-ar' | 'immersive-vr'): Promise<void> {
    const xr = (navigator as any).xr;
    if (!xr) throw new Error('WebXR não disponível neste navegador.');
    const session = await xr.requestSession(mode, { optionalFeatures: ['local-floor', 'dom-overlay'], domOverlay: { root: document.body } });
    const base = this.patient.matrix.clone();
    const c = this.controls.target.clone();
    const k = 0.001; // mm → m
    const place = new THREE.Matrix4()
      .makeTranslation(0, mode === 'immersive-vr' ? 1.4 : 0, -0.5)
      .multiply(new THREE.Matrix4().makeScale(k, k, k))
      .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z))
      .multiply(base);
    this.patient.matrix.copy(place);
    this.patient.matrixWorldNeedsUpdate = true;
    const oldNear = this.camera.near;
    this.camera.near = 0.01;
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType(mode === 'immersive-vr' ? 'local-floor' : 'local');
    if (mode === 'immersive-ar') this.setTransparent(true);
    await this.renderer.xr.setSession(session);
    this.renderer.setAnimationLoop(() => this.renderer.render(this.scene, this.camera));
    session.addEventListener('end', () => {
      this.renderer.setAnimationLoop(null);
      this.renderer.xr.enabled = false;
      this.patient.matrix.copy(base);
      this.patient.matrixWorldNeedsUpdate = true;
      this.camera.near = oldNear;
      this.camera.updateProjectionMatrix();
      this.setTransparent(false);
      this.resize();
    });
  }

  static async xrSupported(mode: 'immersive-ar' | 'immersive-vr'): Promise<boolean> {
    try {
      return !!(await (navigator as any).xr?.isSessionSupported(mode));
    } catch {
      return false;
    }
  }
}

export interface ExtPose {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  R: [number, number, number, number, number, number, number, number, number];
  t: [number, number, number];
  rms: number;
}

/**
 * Tecidos adjacentes partilham a mesma fronteira. Num corte (sem tampa) vê-se essa fronteira
 * "por dentro" e as duas malhas lutam pela profundidade (z-fighting). Aproximamos ligeiramente
 * da câmara as faces traseiras (o interior do tecido onde o plano de corte passa), que assim ganham.
 */
function patchBackfaceBias(mat: THREE.Material, biasMm = 0.35, frontBiasMm = 0) {
  // o three.js partilha programas pelo texto do onBeforeCompile: distinguir pelos parâmetros
  mat.customProgramCacheKey = () => `depthbias:${biasMm}:${frontBiasMm}`;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader =
      'uniform mat4 projectionMatrix;\n' +
      shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        {
          vec3 vp = -vViewPosition;
          float b = gl_FrontFacing ? ${frontBiasMm.toFixed(3)} : ${biasMm.toFixed(3)};
          vp *= max(0.0, 1.0 - b / max(length(vp), 1e-3));
          vec4 cp = projectionMatrix * vec4(vp, 1.0);
          gl_FragDepth = 0.5 * (cp.z / cp.w) + 0.5;
        }`,
      );
  };
}

/** Oclusão ambiente que ignora a camada de anotações e as malhas translúcidas (não fazem sombra de contacto). */
class SurgiAOPass extends GTAOPass {
  constructor(scene: THREE.Scene, camera: THREE.Camera, w: number, h: number, private skip: THREE.Object3D) {
    super(scene, camera, w, h);
  }
  overrideVisibility() {
    super.overrideVisibility();
    this.skip.visible = false;
    // as tampas (stencil) não entram no cálculo das normais/profundidade da oclusão ambiente
    this.scene.traverse((o) => {
      if (o.userData.cap) o.visible = false;
    });
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if ((o as THREE.Sprite).isSprite || (m && !Array.isArray(m) && m.transparent)) o.visible = false;
    });
  }
}
