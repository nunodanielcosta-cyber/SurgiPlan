/**
 * Painel de importação de imagens comuns (JPEG/PNG/…) como pilha de cortes.
 * O utilizador indica a geometria e a janela; o resultado é marcado como não DICOM.
 */
import { PLANE_START, WINDOW_PRESETS, naturalCompare, rgbaToGrey, stackToSlices, type GreyImage, type StackParams, type StackPlane } from '../core/imageStack';
import type { DicomSlice } from '../core/dicom';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const IMG_RE = /\.(jpe?g|png|bmp|webp|gif|tiff?)$/i;

export function isImageFile(f: File): boolean {
  return f.type.startsWith('image/') || IMG_RE.test(f.name);
}

export interface ImageImportDeps {
  build: (slices: DicomSlice[], description: string, p: StackParams) => Promise<void>;
  toast: (m: string, ok?: boolean) => void;
  busy: (on: boolean, msg?: string) => void;
  progress: (msg: string) => void;
}

export class ImageImport {
  private images: GreyImage[] = [];

  constructor(private d: ImageImportDeps) {
    ($('in-images') as HTMLInputElement).onchange = (e) => {
      const files = [...((e.target as HTMLInputElement).files ?? [])];
      (e.target as HTMLInputElement).value = '';
      this.open(files).catch((er) => this.d.toast((er as Error).message));
    };
    const wsel = $('im-window') as HTMLSelectElement;
    wsel.innerHTML = WINDOW_PRESETS.map((w) => `<option value="${w.key}">${w.name}</option>`).join('') + '<option value="custom">Personalizada</option>';
    wsel.onchange = () => {
      const w = WINDOW_PRESETS.find((x) => x.key === wsel.value);
      if (w) {
        ($('im-wl') as HTMLInputElement).value = String(w.wl);
        ($('im-ww') as HTMLInputElement).value = String(w.ww);
      }
      this.updateInfo();
    };
    for (const id of ['im-wl', 'im-ww']) $(id).addEventListener('input', () => (wsel.value = 'custom'));
    ($('im-plane') as HTMLSelectElement).onchange = () => this.updateFirst();
    ($('im-modality') as HTMLSelectElement).onchange = () => {
      $('im-ct').classList.toggle('hidden', ($('im-modality') as HTMLSelectElement).value !== 'CT');
      this.updateInfo();
    };
    for (const id of ['im-px', 'im-slice', 'im-first', 'im-invert']) $(id).addEventListener('input', () => this.updateInfo());
    ($('im-preview-slider') as HTMLInputElement).oninput = () => this.preview();
    $('im-cancel').onclick = () => this.close();
    $('im-import').onclick = () => this.run().catch((er) => this.d.toast((er as Error).message));
    this.updateFirst();
  }

  /** Lê e descodifica as imagens (ordenadas pelo nome) e mostra o painel. */
  async open(files: File[]) {
    const list = files.filter(isImageFile).sort((a, b) => naturalCompare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
    if (list.length < 2) throw new Error('Escolha pelo menos 2 imagens (os cortes seguidos, com nomes por ordem).');
    this.d.busy(true, `A ler ${list.length} imagens…`);
    const images: GreyImage[] = [];
    let colour = 0;
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      for (let i = 0; i < list.length; i++) {
        if (i % 20 === 0) this.d.progress(`A ler imagens… ${i}/${list.length}`);
        const bmp = await createImageBitmap(list[i]);
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const { grey, colourFraction } = rgbaToGrey(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
        colour = Math.max(colour, colourFraction);
        images.push({ name: list[i].name, width: canvas.width, height: canvas.height, grey });
      }
    } finally {
      this.d.busy(false);
    }
    this.images = images;
    const sl = $('im-preview-slider') as HTMLInputElement;
    sl.max = String(images.length - 1);
    sl.value = String(Math.floor(images.length / 2));
    $('im-panel').classList.remove('hidden');
    $('im-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('im-colour').classList.toggle('hidden', colour < 0.002);
    this.preview();
    this.updateInfo();
  }

  close() {
    this.images = [];
    $('im-panel').classList.add('hidden');
  }

  private updateFirst() {
    const plane = ($('im-plane') as HTMLSelectElement).value as StackPlane;
    const [a, b] = PLANE_START[plane];
    const sel = $('im-first') as HTMLSelectElement;
    const v = sel.value;
    sel.innerHTML = `<option value="start">${a}</option><option value="end">${b}</option>`;
    if (v) sel.value = v;
    this.updateInfo();
  }

  private params(): StackParams {
    return {
      pixelMm: Number(($('im-px') as HTMLInputElement).value),
      sliceMm: Number(($('im-slice') as HTMLInputElement).value),
      plane: ($('im-plane') as HTMLSelectElement).value as StackPlane,
      firstIsStart: ($('im-first') as HTMLSelectElement).value === 'start',
      modality: ($('im-modality') as HTMLSelectElement).value as 'CT' | 'MR',
      wl: Number(($('im-wl') as HTMLInputElement).value),
      ww: Number(($('im-ww') as HTMLInputElement).value),
      invert: ($('im-invert') as HTMLInputElement).checked,
    };
  }

  private updateInfo() {
    if (!this.images.length) return;
    const p = this.params(), im = this.images[0];
    const sizes = new Set(this.images.map((x) => `${x.width}×${x.height}`));
    $('im-info').innerHTML =
      `<b>${this.images.length} imagens</b> · ${im.width} × ${im.height} px${sizes.size > 1 ? ` <span class="warnc">(${sizes.size} tamanhos diferentes)</span>` : ''}<br>` +
      `Primeira: ${this.images[0].name} · última: ${this.images[this.images.length - 1].name}<br>` +
      (p.pixelMm > 0 && p.sliceMm > 0
        ? `Campo: ${(im.width * p.pixelMm).toFixed(0)} × ${(im.height * p.pixelMm).toFixed(0)} × ${(this.images.length * p.sliceMm).toFixed(0)} mm`
        : '');
  }

  private preview() {
    const i = Number(($('im-preview-slider') as HTMLInputElement).value) || 0;
    const im = this.images[i];
    if (!im) return;
    const c = $('im-preview') as HTMLCanvasElement;
    c.width = im.width;
    c.height = im.height;
    const ctx = c.getContext('2d')!;
    const data = ctx.createImageData(im.width, im.height);
    for (let k = 0; k < im.grey.length; k++) {
      const g = im.grey[k];
      data.data[k * 4] = data.data[k * 4 + 1] = data.data[k * 4 + 2] = g;
      data.data[k * 4 + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    $('im-preview-label').textContent = `${i + 1}/${this.images.length} · ${im.name}`;
  }

  private async run() {
    const p = this.params();
    const { slices, warnings } = stackToSlices(this.images, p);
    for (const w of warnings) this.d.toast(w);
    const desc = `Imagens ${p.plane} não DICOM (${slices.length}) · píxel ${p.pixelMm} mm · corte ${p.sliceMm} mm` + (p.modality === 'CT' ? ` · janela ${p.wl}/${p.ww}` : '');
    this.close();
    await this.d.build(slices, desc, p);
  }
}
