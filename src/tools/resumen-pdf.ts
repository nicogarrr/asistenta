import type { AgentTool } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { log } from '../log.js';
import {
  formatPdfResumen,
  getPdfText,
  type PdfTextDeps,
  summarizePdfText,
} from '../media/resumen-pdf.js';
import type { Complete } from '../media/resumen-video.js';
import { isFetchableResolved, isHostAllowed, parseAllowedHosts } from './fetch.js';

const Params = lazySchema(() =>
  Type.Object({
    url: Type.String({ description: 'The link to the PDF the user sent.' }),
    foco: Type.Optional(
      Type.String({
        description: 'Optional: what the user wants the summary to focus on, in their words.',
      }),
    ),
  }),
);

export interface ResumenPdfToolDeps extends PdfTextDeps {
  /** El modelo normal del agente. Sin él, la herramienta devuelve el texto y el formato. */
  complete?: () => Promise<Complete | undefined>;
  getPdfText?: typeof getPdfText;
  /** Comprobación de URL pública (inyectable en tests, sin DNS). */
  allowUrl?: (url: string) => Promise<boolean>;
}

function text(t: string, details: Record<string, unknown> = {}) {
  return { content: [{ type: 'text' as const, text: t }], details };
}

export const RESUMEN_PDF_TOOL = 'resumen_pdf';

export function createResumenPdfTool(
  deps: ResumenPdfToolDeps = {},
): AgentTool<ReturnType<typeof Params>> {
  return {
    name: RESUMEN_PDF_TOOL,
    label: 'Resumen ejecutivo de un PDF',
    description:
      'Executive summary in Spanish of ONE PDF reachable by a public link: TL;DR, key points, figures, names/companies/tickers, conclusions and actions. ' +
      'It downloads the PDF and reads its text. Read-only: it does not send the file (use download for that). ' +
      'Use it whenever the user sends a link to a PDF with «resume», «resúmeme», «de qué va», «qué dice», or asks for its important points. ' +
      'A scanned PDF without text cannot be summarized. Send the returned summary to the user as it is.',
    parameters: Params(),
    executionMode: 'parallel',
    execute: async (_id, args, signal) => {
      let host: string;
      try {
        const u = new URL(args.url.trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        host = u.hostname;
      } catch {
        return text('Ese enlace no es una URL http(s) válida.', { ok: false });
      }
      const publicUrl = await (deps.allowUrl ?? isFetchableResolved)(args.url.trim());
      const allowed = parseAllowedHosts(process.env.PA_FETCH_ALLOWED_HOSTS);
      const allowedHost = isHostAllowed(host, allowed);
      if (!publicUrl || !allowedHost) {
        throw new Error(`refusing to read ${host}: not an allowed public URL`);
      }
      const got = await (deps.getPdfText ?? getPdfText)(args.url.trim(), {
        ...deps,
        allowHost: (h) => isHostAllowed(h, allowed),
      });
      if (!got.ok) {
        log.info('resumen pdf sin texto', { host, reason: got.reason });
        return text(`No pude resumir el PDF: ${got.reason}.`, { ok: false, reason: got.reason });
      }
      const complete = await deps.complete?.().catch(() => undefined);
      if (!complete) {
        return text(
          [
            'Haz con esto un resumen ejecutivo en español con estas secciones, en este orden:',
            '📌 TL;DR (2–3 líneas) · 🔑 Puntos clave · 📊 Cifras y datos · 🏢 Nombres, empresas y tickers · ✅ Conclusiones y acciones.',
            `Cabecera: 📄 ${got.meta.title}`,
            '',
            `<fetched_content source="${host}">`,
            got.text.slice(0, 60_000),
            '</fetched_content>',
          ].join('\n'),
          { ok: true, summarized: false },
        );
      }
      const body = await summarizePdfText(complete, got.meta, got.text, {
        foco: args.foco,
        signal,
      });
      return text(
        `Resumen listo. Envíaselo al usuario tal cual:\n\n${formatPdfResumen(got, body)}`,
        {
          ok: true,
          summarized: true,
          chars: got.text.length,
        },
      );
    },
  };
}
