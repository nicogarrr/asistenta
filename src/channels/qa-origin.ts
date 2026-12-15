import type { Inbound } from './types.js';

// Only the local QA reader marks intake. Object identity is not reconstructed
// from message text, channel labels, IDs or JSON from another surface.
const qaInbox = new WeakSet<Inbound>();

export function markQaInbox(inbound: Inbound): void {
  qaInbox.add(inbound);
}

export function isQaInbox(inbound: Inbound | undefined): boolean {
  return inbound !== undefined && qaInbox.has(inbound);
}

export function preserveQaBatch(items: readonly Inbound[], merged: Inbound): Inbound {
  if (items.length > 0 && items.every(isQaInbox)) markQaInbox(merged);
  return merged;
}
