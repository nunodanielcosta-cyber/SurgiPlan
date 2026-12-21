/**
 * Bloco operatório e doente:
 *  - modo bloco: plano passo a passo em ecrã inteiro (teclado/pedal/clicker), o modelo acompanha cada passo;
 *  - realidade aumentada: vídeo da câmara com o modelo sobreposto (alinhamento manual e por pontos), WebXR;
 *  - registo para navegação: pares de pontos modelo ↔ sistema de navegação (FRE/TRE);
 *  - vista para o doente: linguagem simples, antes/depois e folheto imprimível.
 */
import { estimateTRE, rigidRegister, solveCamera } from '../core/registration';
import type { Vec3 } from '../core/volume';
import { Viewer3D } from '../viewer/viewer3d';

export interface PlanStep {
  text: string;
  undone: boolean;
}

export interface OrDeps {
  viewer: Viewer3D;
  steps: () => PlanStep[];
  notes: () => string[];
  /** nº de passos ativos (aplicados) */
  activeCount: () => number;
  undo: () => void;
  redo: () => void;
  landmarks: () => { name: string; p: Vec3 }[];
  clearLandmarks: () => void;
  setLandmarkMode: (on: boolean) => void;
  patientName: () => string;
  toast: (m: string, ok?: boolean) => void;
  redraw: () => void;
  /** estruturas do modelo anatómico em risco no passo k (1…n), em HTML; '' sem modelo */
  stepRisk?: (k: number) => Promise<string>;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const strip = (h: string) => h.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Explicação de um passo do plano em linguagem simples (para o doente). */
export function layExplanation(html: string): { title: string; text: string } {
  const t = strip(html);
  const num = (re: RegExp) => {
    const m = re.exec(t);
    return m ? Number(m[1].replace(/\s/g, '').replace(',', '.')) : NaN;
  };
  if (/^Incisão/i.test(t)) {
    const mm = num(/Incisão de ([\d\s.,]+) mm/);
    return { title: 'Corte na pele', text: `Faz-se um corte na pele${Number.isFinite(mm) ? ` com cerca de ${Math.max(1, Math.round(mm / 10))} cm` : ''}, para chegar à zona a tratar. No fim, a pele é cosida e fica uma cicatriz que tende a ficar menos visível com o tempo.` };
  }
  if (/Ressecção tumor/i.test(t)) {
    const m = num(/margem ([\d.,]+) mm/);
    return { title: 'Retirar o tumor', text: `Retira-se o tumor juntamente com uma margem de tecido saudável à volta${Number.isFinite(m) ? ` (cerca de ${Math.round(m / 10)} cm)` : ''}, para reduzir o risco de ficar doença. O tecido é analisado no laboratório (anatomia patológica).` };
  }
  if (/mandibulectomia|osteotomia|mandíbula/i.test(t) && !/Reconstrução/i.test(t)) return { title: 'Osso da mandíbula', text: 'Remove-se a parte do osso da mandíbula afetada, com cortes planeados no computador e, se indicado, guias feitas à medida para cortar com precisão.' };
  if (/Fíbula/i.test(t)) return { title: 'Reconstrução com osso da perna', text: 'O osso da mandíbula é reconstruído com um osso fino da perna (fíbula), com a sua artéria e veia, que são ligadas a vasos do pescoço. A perna mantém a função; a recuperação da marcha faz-se em poucas semanas.' };
  if (/Reconstrução:/i.test(t)) {
    const name = /Reconstrução: ([^·]+)/.exec(t)?.[1].trim() ?? 'retalho';
    const where: Record<string, string> = {
      'Antebraço radial': 'do antebraço',
      ALT: 'da coxa',
      'Escápula': 'das costas (omoplata)',
      'Crista ilíaca (DCIA)': 'da bacia',
      'Grande dorsal': 'das costas',
      'Reto abdominal': 'da barriga',
      'Grande peitoral (miocutâneo)': 'do peito, sem o desligar da sua circulação',
      'Supraclavicular em ilha': 'do ombro, sem o desligar da sua circulação',
      'Submentoniano em ilha': 'de baixo do queixo, sem o desligar da sua circulação',
    };
    return { title: 'Reconstrução', text: `O espaço deixado é reconstruído com tecido ${where[name] ?? 'de outra parte do corpo'} (${name}), para recuperar a forma e a função (falar, engolir) o melhor possível.` };
  }
  if (/Retalho|avanço|rotação|romboide/i.test(t)) return { title: 'Fecho com pele vizinha', text: 'A ferida é fechada deslocando pele vizinha (retalho local), para que a cor e a textura fiquem semelhantes.' };
  if (/Dissecção|ressecção/i.test(t)) return { title: 'Remoção de tecido', text: 'Remove-se o tecido planeado, protegendo os vasos e nervos importantes da região.' };
  if (/espelho/i.test(t)) return { title: 'Reconstrução da forma', text: 'Reconstrói-se a forma a partir do lado saudável (imagem em espelho).' };
  return { title: 'Passo da cirurgia', text: t };
}

export class OrTool {
  private step = 0;
  private stream: MediaStream | null = null;
  private videoPts: [number, number][] = [];
  private picking = false;
  private entryCount = 0;
  private riskSeq = 0;

  constructor(private d: OrDeps) {
    $('or-start').onclick = () => this.enterOR();
    $('or-exit').onclick = () => this.exit();
    $('or-prev').onclick = () => this.go(this.step - 1);
    $('or-next').onclick = () => this.go(this.step + 1);
    $('pv-start').onclick = () => this.enterPatient();
    $('pv-exit').onclick = () => this.exit();
    $('pv-before').onclick = () => this.go(0);
    $('pv-after').onclick = () => this.go(this.d.steps().length);
    $('pv-prev').onclick = () => this.go(this.step - 1);
    $('pv-next').onclick = () => this.go(this.step + 1);
    $('pv-leaflet').onclick = () => this.leaflet();
    $('ar-start').onclick = () => this.startCamera().catch((e) => this.d.toast((e as Error).message));
    $('ar-exit').onclick = () => this.exit();
    $('ar-lm').onclick = () => {
      this.d.setLandmarkMode(true);
      this.d.toast('Clique no modelo os pontos de referência (ex.: násio, ponta do nariz, mento, tragos, cantos dos olhos).', true);
    };
    $('ar-lm-clear').onclick = () => {
      this.d.clearLandmarks();
      this.videoPts = [];
      this.updateAR();
    };
    $('ar-pick').onclick = () => {
      this.picking = !this.picking;
      if (this.picking) this.videoPts = [];
      this.updateAR();
    };
    $('ar-align').onclick = () => this.align();
    $('ar-unlock').onclick = () => {
      this.d.viewer.setExternalCamera(null);
      this.updateAR();
    };
    ($('ar-opacity') as HTMLInputElement).oninput = (e) => (($('three') as HTMLElement).style.opacity = String((e.target as HTMLInputElement).value));
    $('ar-click').addEventListener('pointerdown', (e) => this.videoClick(e));
    $('nav-register').onclick = () => this.navRegister();
    for (const [id, mode] of [['xr-ar', 'immersive-ar'], ['xr-vr', 'immersive-vr']] as const) {
      const b = $(id) as HTMLButtonElement;
      Viewer3D.xrSupported(mode).then((ok) => {
        b.disabled = !ok;
        b.title = ok ? '' : 'Não suportado neste dispositivo/navegador (RA: Chrome em Android; RV: capacete com WebXR).';
      });
      b.onclick = () => this.d.viewer.startXR(mode).catch((e) => this.d.toast((e as Error).message));
    }
    window.addEventListener('keydown', (e) => {
      if (!document.body.classList.contains('or-mode') && !document.body.classList.contains('patient-mode')) return;
      if (['PageDown', 'ArrowRight', ' ', 'ArrowDown'].includes(e.key)) {
        this.go(this.step + 1);
        e.preventDefault();
        e.stopImmediatePropagation();
      } else if (['PageUp', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
        this.go(this.step - 1);
        e.preventDefault();
        e.stopImmediatePropagation();
      } else if (e.key === 'Escape') this.exit();
    }, true);
  }

  // ---------------------------------------------------------------- passos
  /** Mostra o estado do plano depois de k passos (0 = antes da cirurgia). */
  go(k: number) {
    const n = this.d.steps().length;
    k = Math.max(0, Math.min(n, k));
    let guard = 0;
    while (this.d.activeCount() > k && guard++ < 500) this.d.undo();
    while (this.d.activeCount() < k && guard++ < 500) this.d.redo();
    this.step = k;
    this.render();
  }

  private render() {
    const steps = this.d.steps();
    const n = steps.length;
    const k = this.step;
    if (document.body.classList.contains('or-mode')) {
      $('or-count').textContent = `Passo ${k} de ${n}`;
      $('or-text').innerHTML = k === 0 ? '<b>Antes da cirurgia.</b> Use → / PageDown (pedal ou apresentador) para avançar.' : steps[k - 1].text;
      const seq = ++this.riskSeq;
      $('or-risk').innerHTML = '';
      this.d.stepRisk?.(k).then((h) => {
        if (seq === this.riskSeq) $('or-risk').innerHTML = h;
      }).catch(() => {});
      $('or-list').innerHTML = steps.map((s, i) => `<li class="${i < k ? 'done' : i === k ? 'next' : ''}">${strip(s.text).slice(0, 90)}</li>`).join('') + this.d.notes().map((x) => `<li class="note">${strip(x).slice(0, 90)}</li>`).join('');
    }
    if (document.body.classList.contains('patient-mode')) {
      const e = k === 0 ? { title: 'Antes da cirurgia', text: 'Este é o modelo 3D feito a partir do seu exame (TAC ou RM). Vamos ver, passo a passo, o que está planeado.' } : layExplanation(steps[k - 1].text);
      $('pv-title').textContent = e.title;
      $('pv-text').textContent = e.text;
      $('pv-count').textContent = `${k} / ${n}`;
    }
  }

  private enterOR() {
    this.entryCount = this.d.activeCount();
    document.body.classList.add('or-mode');
    this.step = this.d.activeCount();
    this.render();
    document.documentElement.requestFullscreen?.().catch(() => {});
  }

  /** modo realista antes de entrar na vista do doente (para repor à saída) */
  private realBefore: boolean | null = null;

  private enterPatient() {
    this.entryCount = this.d.activeCount();
    document.body.classList.add('patient-mode');
    // para o doente, o aspeto realista é mais compreensível do que as cores por tecido
    this.realBefore = this.d.viewer.realistic;
    if (!this.realBefore) this.d.viewer.setRealistic(true);
    this.go(0);
  }

  exit() {
    const wasAR = document.body.classList.contains('ar-mode');
    if (document.body.classList.contains('patient-mode') && this.realBefore === false) this.d.viewer.setRealistic(false);
    this.realBefore = null;
    document.body.classList.remove('or-mode', 'patient-mode', 'ar-mode');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (wasAR) this.stopCamera();
    // volta ao estado do plano antes de entrar
    this.go(this.entryCount);
  }

  // ---------------------------------------------------------------- realidade aumentada (câmara)
  private async startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Câmara não disponível neste navegador.');
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    const v = $('ar-video') as HTMLVideoElement;
    v.srcObject = this.stream;
    await v.play();
    this.entryCount = this.d.activeCount();
    document.body.classList.add('ar-mode');
    this.d.viewer.setTransparent(true);
    // campo de visão típico de uma câmara de tablet/telemóvel (~60° vertical)
    this.d.viewer.camera.fov = 50;
    this.d.viewer.camera.updateProjectionMatrix();
    this.updateAR();
  }

  private stopCamera() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.picking = false;
    this.d.viewer.setExternalCamera(null);
    this.d.viewer.setTransparent(false);
    this.d.viewer.camera.fov = 35;
    this.d.viewer.camera.updateProjectionMatrix();
    ($('three') as HTMLElement).style.opacity = '';
  }

  /** Mapeamento vídeo → canvas (o vídeo é mostrado "contain" no viewport). */
  private videoMap() {
    const v = $('ar-video') as HTMLVideoElement;
    const box = $('viewport').getBoundingClientRect();
    const vw = v.videoWidth || 1280, vh = v.videoHeight || 720;
    const s = Math.min(box.width / vw, box.height / vh);
    return { s, ox: (box.width - vw * s) / 2, oy: (box.height - vh * s) / 2, box };
  }

  private videoClick(e: PointerEvent) {
    if (!this.picking) return;
    const m = this.videoMap();
    const x = (e.clientX - m.box.left - m.ox) / m.s, y = (e.clientY - m.box.top - m.oy) / m.s;
    this.videoPts.push([x, y]);
    if (this.videoPts.length >= this.d.landmarks().length) this.picking = false;
    this.updateAR();
  }

  private align() {
    const lms = this.d.landmarks();
    const n = Math.min(lms.length, this.videoPts.length);
    if (n < 4) {
      this.d.toast('São precisos pelo menos 4 pontos (6 ou mais para estimar também a óptica da câmara).');
      return;
    }
    const m = this.videoMap();
    const init = this.d.viewer.currentPoseCV(m);
    const pose = solveCamera(lms.slice(0, n).map((l) => l.p), this.videoPts.slice(0, n), init);
    if (!(pose.t[2] > 0) || !Number.isFinite(pose.rms)) {
      this.d.toast('Não foi possível alinhar: confirme a ordem dos pontos e alinhe primeiro aproximadamente à mão.');
      return;
    }
    this.d.viewer.setExternalCamera(pose, m);
    this.d.toast(`Alinhado: erro de reprojeção ${pose.rms.toFixed(1)} px.`, pose.rms < 15);
    this.updateAR(pose.rms);
  }

  private updateAR(rms?: number) {
    const lms = this.d.landmarks();
    $('ar-status').innerHTML =
      `${lms.length} ponto(s) no modelo · ${this.videoPts.length} no vídeo` +
      (this.picking ? ` · <b>clique no vídeo o ponto ${this.videoPts.length + 1}: ${esc(lms[this.videoPts.length]?.name ?? '')}</b>` : '') +
      (rms !== undefined ? ` · erro ${rms.toFixed(1)} px` : '');
    $('ar-click').classList.toggle('active', this.picking);
    $('ar-pick').textContent = this.picking ? 'Parar' : 'Marcar no vídeo';
    // marcas no vídeo
    const svg = $('ar-marks');
    const m = this.videoMap();
    svg.innerHTML = this.videoPts.map(([x, y], i) => `<circle cx="${x * m.s + m.ox}" cy="${y * m.s + m.oy}" r="6"/><text x="${x * m.s + m.ox + 9}" y="${y * m.s + m.oy - 6}">${i + 1}</text>`).join('');
    this.d.redraw();
  }

  // ---------------------------------------------------------------- registo para navegação
  private navRegister() {
    const lms = this.d.landmarks();
    const lines = ($('nav-pts') as HTMLTextAreaElement).value.split('\n').map((l) => l.trim()).filter(Boolean);
    const phys = lines.map((l) => l.split(/[\s,;]+/).map(Number)).filter((v) => v.length >= 3 && v.slice(0, 3).every(Number.isFinite)).map((v) => [v[0], v[1], v[2]] as Vec3);
    const n = Math.min(lms.length, phys.length);
    if (n < 3) {
      this.d.toast('Marque ≥ 3 pontos no modelo e cole as coordenadas físicas correspondentes (uma linha "x y z" por ponto, mesma ordem).');
      return;
    }
    const r = rigidRegister(lms.slice(0, n).map((l) => l.p), phys.slice(0, n));
    const fle = Number(($('nav-fle') as HTMLInputElement).value) || 1;
    const c = lms.slice(0, n).map((l) => l.p);
    const centroid: Vec3 = [0, 1, 2].map((a) => c.reduce((s, p) => s + p[a], 0) / n) as Vec3;
    const far: Vec3 = [centroid[0], centroid[1], centroid[2] - 60];
    const M = r.R;
    $('nav-out').innerHTML =
      `<table class="tbl"><tr><th>Ponto</th><th>FRE (mm)</th></tr>${r.residuals.map((e, i) => `<tr><td>${esc(lms[i].name)}</td><td class="${e > 3 ? 'warnc' : ''}">${e.toFixed(2)}</td></tr>`).join('')}</table>` +
      `<p>FRE RMS <b>${r.rms.toFixed(2)} mm</b> · TRE estimado no centro ${estimateTRE(c, centroid, fle).toFixed(1)} mm, a 6 cm abaixo ${estimateTRE(c, far, fle).toFixed(1)} mm (FLE ${fle} mm).</p>` +
      `<p class="small">Matriz modelo (LPS) → navegação:</p><pre class="mat">${[0, 1, 2].map((i) => `${M[i * 3].toFixed(5)} ${M[i * 3 + 1].toFixed(5)} ${M[i * 3 + 2].toFixed(5)} ${r.t[i].toFixed(2)}`).join('\n')}\n0 0 0 1</pre>` +
      `<p class="muted small">O FRE baixo não garante exatidão no alvo: verifique sempre com pontos de controlo anatómicos antes de confiar na navegação.</p>`;
  }

  // ---------------------------------------------------------------- folheto
  private leaflet() {
    const steps = this.d.steps();
    const v = this.d.viewer;
    const cur = this.step;
    this.go(0);
    v.setView('oblíqua');
    const before = v.screenshot();
    this.go(steps.length);
    const after = v.screenshot();
    this.go(cur);
    const ex = steps.map((s) => layExplanation(s.text));
    const doc = `<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>A sua cirurgia</title><style>
body{font:15px/1.6 Georgia,serif;color:#222;margin:16mm;max-width:180mm}h1{font:600 24px system-ui,sans-serif;margin:0 0 4px}h2{font:600 17px system-ui,sans-serif;margin:20px 0 4px}
.pics{display:grid;grid-template-columns:1fr 1fr;gap:10px}.pics figure{margin:0}.pics img{width:100%;border-radius:8px;background:#14181f}figcaption{font:13px system-ui,sans-serif;color:#555;text-align:center}
ol li{margin:6px 0}.q{border-bottom:1px solid #bbb;height:28px}.box{background:#f4f1ea;border-radius:8px;padding:10px 14px;margin-top:16px}button{font-size:15px}@media print{.noprint{display:none}}
</style></head><body><p class="noprint"><button onclick="print()">Imprimir</button></p>
<h1>A sua cirurgia</h1><p>${esc(this.d.patientName() || '')}</p>
<p>Preparámos este resumo a partir do modelo 3D feito com o seu exame. Serve para ajudar a perceber o que está planeado; o seu cirurgião vai explicar-lhe os detalhes, os riscos e as alternativas.</p>
<div class="pics"><figure><img src="${before}"><figcaption>Antes</figcaption></figure><figure><img src="${after}"><figcaption>Depois do plano (simulação)</figcaption></figure></div>
<h2>Os passos</h2><ol>${ex.map((e) => `<li><b>${esc(e.title)}.</b> ${esc(e.text)}</li>`).join('') || '<li>O plano ainda não tem passos.</li>'}</ol>
<div class="box"><b>Depois da cirurgia</b><br>Vai ficar internado(a) alguns dias. A equipa vai acompanhar a respiração, a alimentação e a cicatrização. Se tiver dúvidas, pergunte — nenhuma pergunta é demasiado simples.</div>
<h2>As minhas perguntas</h2><div class="q"></div><div class="q"></div><div class="q"></div><div class="q"></div>
<p style="font-size:12px;color:#777;margin-top:20px">As imagens são uma simulação por computador e não representam exatamente o resultado final.</p></body></html>`;
    const w = window.open('', '_blank');
    if (w) {
      w.document.write(doc);
      w.document.close();
    }
  }
}
