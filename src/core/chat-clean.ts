// Filter only protocol markers at line boundaries. Inline examples and fenced code are content.
const tags = ['think', 'thinking', 'reasoning', 'tool_call', 'tool_result'];
const markers = tags.map((name) => `<${name}>`);

export function chatStreamFilter() {
  let pending = '';
  let closing = '';
  let fence = '';
  let atStart = true;
  return (chunk: string, final = false): string => {
    let source = pending + chunk;
    pending = '';
    let visible = '';
    while (source) {
      if (closing) {
        const end = source.search(new RegExp(closing, 'i'));
        if (end < 0) {
          pending = source.slice(1 - closing.length);
          break;
        }
        source = source.slice(end + closing.length);
        closing = '';
        continue;
      }
      if (atStart) {
        const head = source.match(/^[ \t]*([^\n]{0,16})/)?.[1]?.toLowerCase() ?? '';
        const token = fence ? [fence] : [...markers, '~~~', '```'];
        if (
          !final &&
          token.some((t) => t.startsWith(head) && t !== head) &&
          !source.includes('\n')
        ) {
          pending = source;
          break;
        }
        const marker = !fence && markers.find((t) => head.startsWith(t));
        if (marker) {
          closing = `</${marker.slice(1)}`;
          source = source.trimStart().slice(marker.length);
          continue;
        }
        if (fence && head.startsWith(fence)) fence = '';
        else if (!fence && /^(~~~|```)/.test(head)) fence = head.slice(0, 3);
      }
      const newline = source.indexOf('\n');
      atStart = newline >= 0;
      if (!atStart) return visible + source;
      visible += source.slice(0, newline + 1);
      source = source.slice(newline + 1);
    }
    return visible;
  };
}

export function cleanChatText(text: string): string {
  const lines = chatStreamFilter()(text.replace(/\r\n?/g, '\n'), true).split('\n');
  const out: string[] = [];
  let fence = '';
  let previous = '';
  for (const line of lines) {
    const trimmed = line.trim();
    const marker = trimmed.match(/^(```|~~~)/)?.[0];
    if (fence || marker) {
      if (!fence) fence = marker ?? '';
      else if (marker === fence) fence = '';
      previous = '';
      out.push(line);
      continue;
    }
    if (!trimmed) {
      if (out.length && out.at(-1) !== '') out.push('');
      continue;
    }
    if (trimmed === '[object Object]' || /^<\|(im_end|endoftext|eot_id)\|>$/.test(trimmed))
      continue;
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
