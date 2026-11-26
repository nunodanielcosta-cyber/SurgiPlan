import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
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
  private materials = new Map<number, THREE.MeshStandardMaterial>();
  private clipPlanes: THREE.Plane[] = [];
  private needsRender = true;
  private headLight = new THREE.DirectionalLight(0xffffff, 1.6);
  /** cores atuais de cada tecido (para a superfície corporal colorida por vértice) */
  private palette = new Map<number, THREE.Color>();
  private vertexLabels = new Map<number, Uint8Array>();

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0x14181f);
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(35, 1, 5, 5000);
    this.camera.position.set(0, 0, 700);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.addEventListener('change', () => (this.needsRender = true));

    // LPS → cena: x mantém-se (esquerda do doente à direita do ecrã, vista de frente),
    // z (superior) → +Y, y (posterior) → −Z (anterior para a câmara)
    this.patient.matrixAutoUpdate = false;
    this.patient.matrix.set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
    this.patient.add(this.overlay);
    this.scene.add(this.patient);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 0.9));
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.15));
    this.camera.add(this.headLight);
    this.headLight.position.set(150, 250, 0);
    this.scene.add(this.camera);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      this.controls.update();
      if (this.needsRender) {
        this.needsRender = false;
        this.renderer.render(this.scene, this.camera);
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
    this.needsRender = true;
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
      this.vertexLabels.set(def.id, vertexLabels);
    } else {
      this.vertexLabels.delete(def.id);
    }
    g.computeBoundingSphere();
    let mat = this.materials.get(def.id);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: def.color,
        roughness: def.key === 'bone' ? 0.75 : 0.55,
        metalness: 0.0,
        side: THREE.DoubleSide,
      });
      // estruturas: ligeiramente à frente, para ganharem à superfície corporal quando expostas
      patchBackfaceBias(mat, 0.35, def.key === 'struct' ? 0.3 : 0);
      this.materials.set(def.id, mat);
    }
    mat.vertexColors = !!vertexLabels;
    this.applyMaterial(def, mat);
    const m = new THREE.Mesh(g, mat);
    m.name = def.key;
    m.renderOrder = def.opacity < 1 ? 10 : 0;
    m.visible = def.visible;
    this.meshes.set(def.id, m);
    this.patient.add(m);
    if (vertexLabels) this.recolor();
    this.needsRender = true;
  }

  private applyMaterial(def: LabelDef, mat: THREE.MeshStandardMaterial) {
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
    const m = this.meshes.get(def.id);
    if (m) {
      m.visible = def.visible;
      m.renderOrder = def.opacity < 1 ? 10 : 0;
    }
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
  setCustomMesh(name: string, mesh: MeshData | null, color = '#ffffff', opacity = 1) {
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
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, transparent: opacity < 1, opacity, side: THREE.DoubleSide });
      mat.clippingPlanes = this.clipPlanes;
      patchBackfaceBias(mat, 0.35, 0.2);
      const m = new THREE.Mesh(g, mat);
      m.name = name;
      this.customs.set(name, m);
      this.patient.add(m);
    }
    this.needsRender = true;
  }

  clearCustom(prefix: string) {
    for (const k of [...this.customs.keys()]) if (k.startsWith(prefix)) this.setCustomMesh(k, null);
  }

  /** Planos de corte em LPS: mantém os pontos com sign*(p[axis] − value) ≤ 0. */
  setClipping(planes: { axis: 0 | 1 | 2; value: number; keepBelow: boolean }[]) {
    this.clipPlanes.length = 0;
    for (const c of planes) {
      const nLocal = new THREE.Vector3(0, 0, 0);
      nLocal.setComponent(c.axis, c.keepBelow ? -1 : 1);
      const pLocal = new THREE.Vector3(0, 0, 0);
      pLocal.setComponent(c.axis, c.value);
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
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }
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
