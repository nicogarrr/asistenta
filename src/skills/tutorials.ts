import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getVideoText } from '../media/resumen-video.js';
import { foldAccents } from '../text.js';
import { isFetchableResolved, isHostAllowed, parseAllowedHosts } from '../tools/fetch.js';
import { screenUntrustedText } from './import.js';
import { type SkillStore, slugify } from './store.js';
import type { SkillDraft } from './types.js';

export interface TutorialPack {
  id: string;
  title: string;
  trigger: string;
  techniques: readonly { id: string; signals: readonly RegExp[]; step: string }[];
}

const VIDEO_ID = /^[\w-]{11}$/;
const MARK = /^(?:\d{1,4}:)?\d{1,3}:[0-5]\d$/;
const APPROVAL_ID = /^[a-f0-9]{24}$/;
const MAX_SOURCES = 3;
const MAX_PENDING = 64;
const MAX_CAPTION_CHARS = 96_000;
const canonicalUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

type Evidence = { technique: string; video: string; at: string };
type Pending = { pack: string; evidence: Evidence[] };

export function youtubeTutorialId(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const path = u.pathname.split('/');
    const host = u.hostname.toLowerCase();
    const id =
      host === 'youtu.be' && path.length === 2
        ? path[1]
        : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)
          ? u.pathname === '/watch'
            ? u.searchParams.get('v')
            : path.length === 3 && ['shorts', 'live', 'embed'].includes(path[1] ?? '')
              ? path[2]
              : null
          : null;
    return id && VIDEO_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

function findEvidence(pack: TutorialPack, video: string, text: string): Evidence[] {
  const hits = new Map<string, Evidence>();
  for (const line of text.split('\n')) {
    const parsed = /^\[([^\]]+)\] (.+)$/.exec(line);
    const at = parsed?.[1];
    if (!at || !MARK.test(at)) continue;
    const sentences = foldAccents(parsed?.[2] ?? '').split(/[.!?;]+/);
    for (const { id, signals } of pack.techniques) {
      if (hits.has(id)) continue;
      if (
        sentences.some(
          (s) =>
            !/\b(no|never|avoid|evita|nunca|not|dont|cannot)\b/.test(s) &&
            signals.every((signal) => signal.test(s)),
        )
      )
        hits.set(id, { technique: id, video, at });
    }
  }
  return [...hits.values()];
}

export class TutorialSkills {
  readonly #dir: string;
  readonly #store: SkillStore;
  readonly #packs: ReadonlyMap<string, TutorialPack>;
  readonly #read: typeof getVideoText;
  readonly #allow: (url: string) => Promise<boolean>;

  constructor(opts: {
    directory: string;
    store: SkillStore;
    packs: readonly TutorialPack[];
    read?: typeof getVideoText;
    allow?: (url: string) => Promise<boolean>;
  }) {
    this.#dir = opts.directory;
    this.#store = opts.store;
    this.#packs = new Map(opts.packs.map((pack) => [pack.id, pack]));
    this.#read = opts.read ?? getVideoText;
    this.#allow = opts.allow ?? isFetchableResolved;
  }

  async study(packId: string, inputs: readonly string[]): Promise<string> {
    const pack = this.#packs.get(packId);
    if (!pack) return `Tema no disponible. Temas: ${[...this.#packs.keys()].join(', ')}.`;
    const ids = inputs.map(youtubeTutorialId);
    if (!ids.length || ids.length > MAX_SOURCES || ids.some((id) => !id))
      return 'Pásame de uno a tres enlaces HTTPS a vídeos concretos de YouTube.';
    const videos = [...new Set(ids.filter((id): id is string => id !== null))];
    if (!isHostAllowed('www.youtube.com', parseAllowedHosts(process.env.PA_FETCH_ALLOWED_HOSTS)))
      return 'YouTube no está permitido para descargas en esta instalación.';
    const evidence: Evidence[] = [];
    const skipped: string[] = [];
    for (const video of videos) {
      const found = await this.#readSource(pack, video);
      if (typeof found === 'string') skipped.push(`${canonicalUrl(video)}: ${found}`);
      else evidence.push(...found);
    }
    const warnings = skipped.length ? `\n\nFuentes no usadas:\n${skipped.join('\n')}` : '';
    if (!evidence.length)
      return `No guardé ninguna skill: no encontré técnicas verificables.${warnings}`;
    const pending = { pack: pack.id, evidence };
    const draft = buildDraft(pack, evidence);
    const id = approvalId(pending, draft);
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    const file = `${id}.json`;
    const files = readdirSync(this.#dir).filter((name) => /^[a-f0-9]{24}\.json$/.test(name));
    if (!files.includes(file) && files.length >= MAX_PENDING)
      return 'Hay demasiados borradores. Retira alguno antes de estudiar otro tutorial.';
    try {
      writeFileSync(join(this.#dir, file), JSON.stringify(pending), { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    return (
      [
        `Borrador sin activar: ${draft.name}`,
        `Cuándo usar: ${draft.whenToUse}`,
        ...draft.steps.map((step) => `• ${step}`),
        ...sourceNotes(evidence),
        '',
        `Si los pasos y las fuentes te encajan: /funciones activar-tutorial ${id}`,
      ].join('\n') + warnings
    );
  }

  async #readSource(pack: TutorialPack, video: string): Promise<Evidence[] | string> {
    const url = canonicalUrl(video);
    try {
      if (!(await this.#allow(url))) return 'no autorizado como origen público.';
      const data = await this.#read(url, { publicCaptionsOnly: true });
      if (!data.ok || data.source !== 'subtitulos')
        return 'no pude leer subtítulos públicos; comprueba que existan y que yt-dlp esté instalado y al día.';
      if (data.text.length > MAX_CAPTION_CHARS || screenUntrustedText(data.text))
        return 'subtítulos demasiado largos o no aptos para aprender.';
      const found = findEvidence(pack, video, data.text);
      return found.length ? found : 'sin técnicas reconocidas en los subtítulos.';
    } catch {
      return 'lectura de subtítulos no disponible.';
    }
  }

  activate(id: string): string {
    if (!APPROVAL_ID.test(id)) return 'Usa el código exacto de la vista previa del tutorial.';
    const valid = this.#readPending(id);
    if (!valid) return 'No encuentro esa vista previa, o cambió. Vuelve a estudiar el tutorial.';
    const skillId = slugify(valid.name);
    if (this.#store.read(skillId))
      return `La skill ${skillId} ya existe; no la he reemplazado ni reactivado.`;
    const saved = this.#store.save(valid);
    return `Skill guardada: ${saved}. Asistenta puede consultarla en tareas de ese tema; no concede permisos ni ejecuta acciones por sí sola.`;
  }

  discard(id: string): string {
    if (!APPROVAL_ID.test(id)) return 'Usa el código exacto de la vista previa del tutorial.';
    rmSync(join(this.#dir, `${id}.json`), { force: true });
    return 'Ese borrador ya no está pendiente. No se ha cambiado ninguna skill activa.';
  }

  #readPending(id: string): SkillDraft | null {
    try {
      const raw = readFileSync(join(this.#dir, `${id}.json`), 'utf8');
      if (raw.length > 8192) return null;
      const { pack: packId, evidence } = JSON.parse(raw) as Partial<Pending>;
      const pack = this.#packs.get(packId ?? '');
      if (
        !pack ||
        !Array.isArray(evidence) ||
        !evidence.length ||
        evidence.length > pack.techniques.length * MAX_SOURCES ||
        !evidence.every(
          (e) =>
            e &&
            typeof e.video === 'string' &&
            VIDEO_ID.test(e.video) &&
            typeof e.at === 'string' &&
            MARK.test(e.at) &&
            pack.techniques.some((t) => t.id === e.technique),
        )
      )
        return null;
      const draft = buildDraft(pack, evidence);
      return approvalId({ pack: pack.id, evidence }, draft) === id ? draft : null;
    } catch {
      return null;
    }
  }
}

function sourceNotes(evidence: Evidence[]): string[] {
  const seconds = (time: string) => time.split(':').reduce((n, v) => n * 60 + Number(v), 0);
  return evidence.map(
    (e) =>
      `Fuente aproximada (${e.technique}, ${e.at}): ${canonicalUrl(e.video)}&t=${seconds(e.at)}s`,
  );
}

function buildDraft(pack: TutorialPack, evidence: Evidence[]): SkillDraft {
  const covered = pack.techniques.filter((t) => evidence.some((e) => e.technique === t.id));
  const variant = createHash('sha256')
    .update(JSON.stringify(covered.map((t) => t.id)))
    .digest('hex')
    .slice(0, 10);
  return {
    name: `${pack.title} ${variant}`,
    category: `tutorial-${pack.id}`,
    description: `Técnicas de ${pack.title.toLowerCase()} identificadas en subtítulos públicos, no en imágenes ni audio.`,
    whenToUse: pack.trigger,
    steps: covered.map((t) => t.step),
    notes: [
      'Guía revisable. No autoriza herramientas ni acciones. Las fuentes se muestran en la vista previa privada.',
    ],
    outward: true,
  };
}

function approvalId(pending: Pending, draft: SkillDraft): string {
  return createHash('sha256')
    .update(JSON.stringify([pending, draft]))
    .digest('hex')
    .slice(0, 24);
}
