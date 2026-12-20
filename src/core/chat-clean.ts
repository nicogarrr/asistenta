// Protocol markers only count at line boundaries; inline examples and fenced code are content.
const STANDARD_TAG_NAMES = [
  'think',
  'thinking',
  'thought',
  'reasoning',
  'reflection',
  'analysis',
  'scratchpad',
  'internal',
  'tool_call',
  'tool_result',
  'tool_code',
  'tool_output',
  'function_call',
  'function_calls',
  'invoke',
  'mcp_output',
  'antml:function_calls',
  'antml:invoke',
] as const;

const ANGLE_BLOCK_NAMES = [
  ...STANDARD_TAG_NAMES,
  '｜DSML｜function_calls',
  '|DSML|function_calls',
] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ANGLE_NAME_PATTERN = ANGLE_BLOCK_NAMES.map(escapeRegExp).join('|');
const ANGLE_OPEN_RE = new RegExp(
  `^<(${ANGLE_NAME_PATTERN})(?:\\s[^>\n]*?)?(\\/?)>`,
  'i',
);
const ANGLE_PARTIAL_HEAD_RE = new RegExp(
  `^<(?:${ANGLE_NAME_PATTERN})(?=[\\s/]|$)`,
  'i',
);
const ORPHAN_ANGLE_CLOSE_RE = new RegExp(
  `^<\\/(?:${ANGLE_NAME_PATTERN}|｜thought｜)\\s*>$`,
  'i',
);
const ORPHAN_ANGLE_PARTIAL_RE = new RegExp(
  `^<\\/(?:${ANGLE_NAME_PATTERN}|｜thought｜)\\s*$`,
  'i',
);

interface BlockClose {
  close: RegExp;
  keepTail: number;
}

const SPECIAL_BLOCKS: ReadonlyArray<{ open: string; close: RegExp; keepTail: number }> = [
  {
    open: '<｜tool▁calls▁begin｜>',
    close: /<｜tool▁calls▁end｜>/i,
    keepTail: 24,
  },
  {
    open: '<｜tool▁call▁begin｜>',
    close: /<｜tool▁call▁end｜>/i,
    keepTail: 24,
  },
  {
    open: '<｜thought｜>',
    close: /(?:<\/｜thought｜>|<｜\/thought｜>)/i,
    keepTail: 20,
  },
];

const debris = [
  '[object Object]',
  '<|im_end|>',
  '<|endoftext|>',
  '<|eot_id|>',
  '<|end_of_turn|>',
  '<|end|>',
  '<｜end▁of▁sentence｜>',
  '<｜begin▁of▁sentence｜>',
];

const ORPHAN_SPECIAL_CLOSES = [
  '<｜/thought｜>',
  '<｜tool▁calls▁end｜>',
  '<｜tool▁call▁end｜>',
] as const;

const LOWER_OPEN_PREFIXES = [
  ...ANGLE_BLOCK_NAMES.map((name) => `<${name.toLowerCase()}`),
  ...SPECIAL_BLOCKS.map((b) => b.open.toLowerCase()),
];

const LOWER_ORPHAN_CLOSES = [
  ...ANGLE_BLOCK_NAMES.map((name) => `</${name.toLowerCase()}>`),
  '</｜thought｜>',
  ...ORPHAN_SPECIAL_CLOSES.map((t) => t.toLowerCase()),
];

const TRAILING_CONTROL_RE =
  /(?:<\|(?:im_end|endoftext|eot_id|end_of_turn|end)\|>|<｜(?:end▁of▁sentence|begin▁of▁sentence)｜>)+$/;

const LEAKED_PREFIXES = [
  /^(?:\[Por voz desde \/voz[^\]]*\]\s*)+/i,
  /^(?:\[nota de voz transcrita\]\s*[:\-–—]?\s*)+/i,
  /^(?:assistant|asistente)\s*:\s*(?=\S)/i,
] as const;

function isStandaloneNoise(trimmedEnd: string): boolean {
  if (debris.includes(trimmedEnd)) return true;
  if (ORPHAN_ANGLE_CLOSE_RE.test(trimmedEnd)) return true;
  const lower = trimmedEnd.toLowerCase();
  return ORPHAN_SPECIAL_CLOSES.some((t) => t.toLowerCase() === lower);
}

function isPendingProtocolHead(head: string): boolean {
  if (!head) return true;
  if (isStandaloneNoise(head.trimEnd())) return true;
  if (debris.some((token) => token.startsWith(head))) return true;
  if (!head.startsWith('<')) return false;
  const lower = head.toLowerCase();
  if (LOWER_ORPHAN_CLOSES.some((t) => t.startsWith(lower))) return true;
  if (ORPHAN_ANGLE_PARTIAL_RE.test(head)) return true;
  if (head.includes('>')) return false;
  if (LOWER_OPEN_PREFIXES.some((p) => p.startsWith(lower))) return true;
  return ANGLE_PARTIAL_HEAD_RE.test(head);
}

function matchOpeningBlock(
  head: string,
): { consumed: number; block?: BlockClose } | undefined {
  const angle = ANGLE_OPEN_RE.exec(head);
  if (angle) {
    const tagName = angle[1] ?? '';
    const selfClosing = angle[2] === '/';
    return {
      consumed: angle[0].length,
      ...(selfClosing
        ? {}
        : {
            block: {
              close: new RegExp(`</${escapeRegExp(tagName)}\\s*>`, 'i'),
              keepTail: Math.max(tagName.length + 12, 32),
            },
          }),
    };
  }
  const lower = head.toLowerCase();
  for (const spec of SPECIAL_BLOCKS) {
    if (lower.startsWith(spec.open.toLowerCase())) {
      return {
        consumed: spec.open.length,
        block: { close: spec.close, keepTail: spec.keepTail },
      };
    }
  }
  return undefined;
}

function isRawJsonToolCall(trimmed: string): boolean {
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const o = parsed as Record<string, unknown>;
  if (typeof o.name === 'string' && ('arguments' in o || 'parameters' in o || 'args' in o)) {
    return true;
  }
  if (typeof o.tool === 'string' && ('action' in o || 'input' in o || 'args' in o)) {
    return true;
  }
  if ((o.type === 'function' || o.type === 'tool_use') && ('function' in o || 'name' in o)) {
    return true;
  }
  return false;
}

// A shorter run, the other delimiter or a line with an info string inside a
// block is code, not a closing fence. Use the same rule for deltas and final text.
function nextFence(open: string, line: string): string {
  const match = /^[ \t]*(`{3,}|~{3,})/.exec(line);
  const marker = match?.[1];
  if (!marker) return open;
  if (open) return marker.startsWith(open) && line.trim() === marker ? '' : open;
  if (marker.startsWith('`') && line.slice(match[0].length).includes('`')) return '';
  return marker;
}

export function chatStreamFilter() {
  let pending = '';
  let closing: BlockClose | undefined;
  let fence = '';
  let fenceLine: string | null = '';
  let atStart = true;
  let afterCR = false;
  return (chunk: string, final = false): string => {
    // Normalize before looking for tags, even if a CRLF pair straddles deltas.
    if (chunk) {
      if (afterCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
      afterCR = chunk.endsWith('\r');
    }
    let source = pending + chunk.replace(/\r\n?/g, '\n');
    pending = '';
    let visible = '';
    while (source) {
      if (closing) {
        const end = closing.close.exec(source);
        if (!end) {
          // Keep enough tail so a closing tag split across chunks is still matched.
          pending = source.slice(-closing.keepTail);
          break;
        }
        source = source.slice(end.index + end[0].length);
        closing = undefined;
        continue;
      }
      const newline = source.indexOf('\n');
      const line = newline < 0 ? source : source.slice(0, newline);
      if (atStart && !fence) {
        const head = line.trimStart();
        if (!head || head.startsWith('<') || head.startsWith('[')) {
          const opened = matchOpeningBlock(head);
          if (opened) {
            closing = opened.block;
            source = source.slice(line.length - head.length + opened.consumed);
            continue;
          }
          // A bare terminator is noise, but `<|im_end|> significa…` is prose.
          if (!final && newline < 0 && isPendingProtocolHead(head)) {
            pending = source;
            break;
          }
          if (isStandaloneNoise(head.trimEnd())) {
            if (newline < 0) break;
            source = source.slice(newline + 1);
            continue;
          }
        }
      }

      // Emit code immediately. Only keep a possible fence until its line ends:
      // three ticks can still become four or be followed by a language name.
      if (fenceLine !== null) {
        const candidate = fenceLine + line;
        if (newline >= 0) fence = nextFence(fence, candidate);
        else fenceLine = /^[ \t]*(?:[`~]|$)/.test(candidate) ? candidate : null;
      }
      atStart = newline >= 0;
      if (!atStart) return visible + source;
      fenceLine = '';
      visible += source.slice(0, newline + 1);
      source = source.slice(newline + 1);
    }
    return visible;
  };
}

function stripLeakedPrefixes(text: string): string {
  const startTrimmed = text.trimStart();
  let cleaned = startTrimmed;
  let prev: string;
  do {
    prev = cleaned;
    for (const re of LEAKED_PREFIXES) {
      cleaned = cleaned.replace(re, '');
    }
    cleaned = cleaned.trimStart();
  } while (cleaned !== prev);
  return cleaned === startTrimmed ? text : cleaned;
}

export function cleanChatText(text: string): string {
  let current = stripLeakedPrefixes(text);
  for (;;) {
    const lines = chatStreamFilter()(current, true).split('\n');
    const out: string[] = [];
    let fence = '';
    let previous = '';
    for (const line of lines) {
      const wasOpen = fence !== '';
      fence = nextFence(fence, line);
      if (wasOpen || fence) {
        previous = '';
        out.push(line);
        continue;
      }
      const cleanedLine = line.trimEnd().replace(TRAILING_CONTROL_RE, '').trimEnd();
      const trimmed = cleanedLine.trim();
      if (!trimmed) {
        if (out.length && out.at(-1) !== '') out.push('');
        continue;
      }
      if (isRawJsonToolCall(trimmed)) continue;
      if (
        trimmed === previous &&
        trimmed.length >= 12 &&
        /[.!?…]$/.test(trimmed) &&
        !/^([-*+>#|]|\d+[.)])/.test(trimmed)
      )
        continue;
      previous = trimmed;
      out.push(cleanedLine);
    }
    const joined = out.join('\n').trim();
    const next = stripLeakedPrefixes(joined).trim();
    if (next === joined) return next;
    current = next;
  }
}
