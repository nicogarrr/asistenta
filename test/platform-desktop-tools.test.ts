import { describe, expect, it } from 'vitest';
import { DESKTOP_ONLY_TOOLS, toolsForMode } from '../src/platform.js';
import type { TvToolDeps } from '../src/tools/tv.js';
import { createTvTool } from '../src/tools/tv.js';

const tool = (name: string) => ({ name });

describe('desktop-only tools', () => {
  it('TV and computer tools are desktop-only', () => {
    expect(DESKTOP_ONLY_TOOLS.has('tv')).toBe(true);
    const all = [tool('read'), tool('tv'), tool('computer')];
    expect(toolsForMode(all, false).map((t) => t.name)).toEqual(['read']);
    expect(toolsForMode(all, true).map((t) => t.name)).toEqual(['read', 'tv', 'computer']);
  });

  it('the set name matches the registered TV factory', () => {
    const tv = createTvTool({} as unknown as TvToolDeps);
    expect(DESKTOP_ONLY_TOOLS.has(tv.name)).toBe(true);
  });
});
