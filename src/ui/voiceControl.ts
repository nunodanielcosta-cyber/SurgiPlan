import { matchTarget, parseCommand, VOICE_HELP_PT, type VoiceCommand } from '../core/voice';
import { getLang } from '../i18n/i18n';

export interface VoiceDeps {
  run: (c: VoiceCommand) => string | null;
  /** nomes das camadas/estruturas que se podem mostrar/esconder */
  targets: () => string[];
  toast: (m: string, ok?: boolean) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type Rec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: any) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: any) => void) | null;
};

/** Comandos de voz (Web Speech API) para o modo bloco. */
export class VoiceControl {
  private rec: Rec | null = null;
  active = false;

  static supported(): boolean {
    return !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  }

  constructor(private d: VoiceDeps) {
    for (const id of ['voice-toggle', 'or-voice']) $(id).onclick = () => (this.active ? this.stop() : this.start());
    if (!VoiceControl.supported())
      for (const id of ['voice-toggle', 'or-voice']) {
        ($(id) as HTMLButtonElement).disabled = true;
        $(id).title = 'Este navegador não tem reconhecimento de voz (use Safari, Chrome ou Edge).';
      }
  }

  start() {
    const R = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!R) return;
    const rec: Rec = new R();
    rec.lang = getLang() === 'en' ? 'en-US' : 'pt-PT';
    rec.continuous = true;
    rec.interimResults = false;
    rec.maxAlternatives = 3;
    rec.onresult = (e: any) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (!e.results[i].isFinal) continue;
        const alts: string[] = [];
        for (let a = 0; a < e.results[i].length; a++) alts.push(e.results[i][a].transcript);
        this.handle(alts);
      }
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.d.toast('Sem acesso ao microfone: autorize-o nas definições do navegador.');
        this.stop();
      }
    };
    // o reconhecimento pára sozinho após silêncio: recomeça enquanto estiver ativo
    rec.onend = () => {
      if (this.active)
        try {
          rec.start();
        } catch {
          /* já a correr */
        }
    };
    try {
      rec.start();
    } catch (e) {
      this.d.toast((e as Error).message);
      return;
    }
    this.rec = rec;
    this.active = true;
    document.body.classList.add('voice-on');
    $('voice-ind').classList.remove('hidden');
    $('voice-heard').textContent = 'A ouvir… diga "ajuda" para ver os comandos.';
    $('voice-help').classList.remove('hidden');
    $('voice-help').textContent = `Comandos: ${VOICE_HELP_PT}`;
  }

  stop() {
    this.active = false;
    this.rec?.stop();
    this.rec = null;
    document.body.classList.remove('voice-on');
    $('voice-ind').classList.add('hidden');
    $('voice-help').classList.add('hidden');
  }

  /** Executa a primeira alternativa reconhecida que seja um comando. */
  handle(alternatives: string[]) {
    for (const t of alternatives) {
      const c = parseCommand(t);
      if (!c) continue;
      if (c.cmd === 'stop') {
        this.stop();
        return;
      }
      if (c.cmd === 'help') {
        $('voice-heard').textContent = VOICE_HELP_PT;
        return;
      }
      if (c.cmd === 'show') {
        const names = this.d.targets();
        const i = matchTarget(c.target, names);
        if (i < 0) {
          $('voice-heard').textContent = `«${t}» — não encontrei "${c.target}"`;
          return;
        }
        c.target = names[i];
      }
      const out = this.d.run(c);
      $('voice-heard').textContent = `«${t}» → ${out ?? 'feito'}`;
      return;
    }
    $('voice-heard').textContent = `«${alternatives[0] ?? ''}» — comando não reconhecido`;
  }
}
