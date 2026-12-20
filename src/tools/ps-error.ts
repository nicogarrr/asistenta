/**
 * Resumen de un fallo de PowerShell apto para el log.
 *
 * El error de execFile lleva la línea de órdenes entera (`cmd`, `message`): el script,
 * que puede incluir títulos de ventana, texto del usuario o rutas. Al log solo va el
 * código de salida, la señal y la primera línea de stderr con lo entrecomillado tapado.
 */
const CLIXML_PREFIX_RE = /^\s*#< CLIXML\b/i;
const CLIXML_ERROR_TAG_RE = /<S\b[^>]*\bS=["']Error["'][^>]*>([\s\S]*?)<\/S>/gi;
const CLIXML_ANY_TAG_RE = /<S(?:\s+[^>]*)?>([\s\S]*?)<\/S>/gi;

function decodeClixmlFragment(raw: string): string {
  return raw
    .replace(/_x000D__x000A_/gi, '\n')
    .replace(/_x000[AD]_/gi, '\n')
    .replace(/_x0009_/gi, '\t')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function extractClixmlLines(raw: string, tagRe: RegExp): string[] {
  const lines: string[] = [];
  tagRe.lastIndex = 0;
  for (const match of raw.matchAll(tagRe)) {
    const decoded = decodeClixmlFragment(match[1] ?? '');
    for (const part of decoded.split(/\r?\n/)) {
      const trimmed = part.trim();
      if (trimmed.length > 0) lines.push(trimmed);
    }
  }
  return lines;
}

function decodeStderrText(stderr: string): string {
  if (!CLIXML_PREFIX_RE.test(stderr)) return stderr;
  const errorLines = extractClixmlLines(stderr, CLIXML_ERROR_TAG_RE);
  if (errorLines.length > 0) return errorLines.join('\n');
  const fallbackLines = extractClixmlLines(stderr, CLIXML_ANY_TAG_RE);
  if (fallbackLines.length > 0) return fallbackLines.join('\n');
  return decodeClixmlFragment(
    stderr.replace(/^\s*#< CLIXML[^\r\n]*(?:\r?\n)?/i, '').replace(/<[^>]+>/g, ' '),
  );
}

function scrubInlineSecrets(text: string): string {
  return text
    .replace(/\b(Bearer\s+)(?!'…')([^\s;&|<>]+)/gi, '$1[redacted]')
    .replace(
      /(-(?:Password|Pass|Token|ApiKey|Secret|Credential)(?:\s+|:\s*))(?!'…')(?:"[^"]*"|'[^']*'|[^\s;&|<>]+)/gi,
      '$1[redacted]',
    )
    .replace(
      /\b(token|password|passwd|pwd|secret|api[_-]?key|credential)(\s*[:=]\s*)(?!'…')(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
      '$1$2[redacted]',
    )
    .replace(
      /\b(?:github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{4,}|AIza[0-9A-Za-z_-]{8,})\b/g,
      '[redacted]',
    );
}

export function psErrorSummary(err: unknown): {
  code?: number | string;
  signal?: string;
  killed?: boolean;
  stderr?: string;
  message?: string;
} {
  const e = (err ?? {}) as { code?: unknown; signal?: unknown; killed?: unknown; stderr?: unknown };
  const out: ReturnType<typeof psErrorSummary> = {};
  if (typeof e.code === 'number' || typeof e.code === 'string') out.code = e.code;
  if (typeof e.signal === 'string') out.signal = e.signal;
  if (e.killed === true) out.killed = true;
  // Un Error que no viene de execFile (sin `cmd`) no lleva la línea de órdenes.
  if (err instanceof Error && !('cmd' in err) && out.code === undefined) {
    out.message = scrubInlineSecrets(err.message).slice(0, 160);
  }
  const rawStderr = typeof e.stderr === 'string' ? e.stderr : '';
  const stderr = decodeStderrText(rawStderr);
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (line) {
    const masked = line.replace(/'[^']*'|"[^"]*"|«[^»]*»|‘[^’]*’|“[^”]*”/g, "'…'");
    out.stderr = scrubInlineSecrets(masked).slice(0, 160);
  }
  return out;
}
