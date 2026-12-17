// Protocol markers only count at line boundaries; inline examples and fenced code are content.
const markers = ['think', 'thinking', 'reasoning', 'tool_call', 'tool_result'].map((name) => ({
  open: `<${name}>`,
  close: new RegExp(`</${name}>`, 'i'),
}));
const debris = ['[object Object]', '<|im_end|>', '<|endoftext|>', '<|eot_id|>'];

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
  let closing: (typeof markers)[number] | undefined;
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
          // A split closing tag can leave at most the opening tag's length.
          pending = source.slice(-closing.open.length);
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
          const prefix = head.slice(0, 16).toLowerCase();
          const noise = debris.includes(head.trimEnd());
          // A bare terminator is noise, but `<|im_end|> significa…` is prose.
          if (
            !final &&
            newline < 0 &&
            (markers.some(({ open }) => open.startsWith(prefix) && open !== prefix) ||
              noise ||
              debris.some((token) => token.startsWith(head)))
          ) {
            pending = source;
            break;
          }
          if (noise) {
            if (newline < 0) break;
            source = source.slice(newline + 1);
            continue;
          }
          closing = markers.find(({ open }) => prefix.startsWith(open));
          if (closing) {
            source = source.slice(line.length - head.length + closing.open.length);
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

export function cleanChatText(text: string): string {
  const lines = chatStreamFilter()(text, true).split('\n');
  const out: string[] = [];
  let fence = '';
  let previous = '';
  for (const line of lines) {
    const trimmed = line.trim();
    const wasOpen = fence !== '';
    fence = nextFence(fence, line);
    if (wasOpen || fence) {
      previous = '';
      out.push(line);
      continue;
    }
    if (!trimmed) {
      if (out.length && out.at(-1) !== '') out.push('');
      continue;
    }
    if (
      trimmed === previous &&
      trimmed.length >= 12 &&
      /[.!?…]$/.test(trimmed) &&
      !/^([-*+>#|]|\d+[.)])/.test(trimmed)
    )
      continue;
    previous = trimmed;
    out.push(line.trimEnd());
  }
  return out.join('\n').trim();
}
