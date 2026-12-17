import { describe, expect, it } from 'vitest';
import {
  RECEIPT_GENESIS_HASH,
  ReceiptChain,
  sanitizeReceiptSummary,
  verifyReceipts,
} from '../src/core/receipt-chain.js';

function chain(): ReceiptChain {
  let tick = 1_000;
  let n = 0;
  return new ReceiptChain([], { now: () => tick++, newId: () => `r${n++}` });
}

describe('cadena de recibos', () => {
  it('enlaza cada recibo con el hash del anterior desde el génesis', () => {
    const c = chain();
    const first = c.append({ taskId: 't1', kind: 'created', summary: 'Tarea creada' });
    const second = c.append({
      taskId: 't1',
      kind: 'step-done',
      summary: 'Paso hecho',
      data: { step: 'login' },
    });

    expect(first.seq).toBe(0);
    expect(first.prevHash).toBe(RECEIPT_GENESIS_HASH);
    expect(second.seq).toBe(1);
    expect(second.prevHash).toBe(first.hash);
    expect(c.headHash).toBe(second.hash);
    expect(c.verify()).toEqual({ ok: true });
  });

  it('detecta un recibo alterado, borrado o reordenado', () => {
    const c = chain();
    c.append({ taskId: 't1', kind: 'created', summary: 'Tarea creada' });
    c.append({ taskId: 't1', kind: 'step-done', summary: 'Paso hecho' });
    c.append({ taskId: 't1', kind: 'done', summary: 'Fin' });
    const receipts = c.receipts;

    const altered = receipts.map((r, i) => (i === 1 ? { ...r, summary: 'Otra cosa' } : r));
    expect(verifyReceipts(altered)).toMatchObject({ ok: false, brokenAtSeq: 1 });

    const deleted = [receipts[0], receipts[2]].filter((r) => r !== undefined);
    expect(verifyReceipts(deleted).ok).toBe(false);

    const reordered = [receipts[1], receipts[0], receipts[2]].filter((r) => r !== undefined);
    expect(verifyReceipts(reordered).ok).toBe(false);

    expect(() => new ReceiptChain(altered)).toThrow(/rota/);
  });

  it('rechaza datos que huelen a secreto y sanea URLs con query', () => {
    const c = chain();
    expect(() =>
      c.append({ taskId: 't1', kind: 'x', summary: 'ok', data: { password: 'hunter2' } }),
    ).toThrow(/nunca llevan secretos/);
    expect(() =>
      c.append({ taskId: 't1', kind: 'x', summary: 'ok', data: { sessionToken: 'abc' } }),
    ).toThrow(/nunca llevan secretos/);

    const receipt = c.append({
      taskId: 't1',
      kind: 'navigate',
      summary: 'Abrió https://ejemplo.es/cuenta?token=secreto123#frag y siguió',
      data: { vaultRef: 'site:ejemplo.es:password', origin: 'https://ejemplo.es' },
    });
    expect(receipt.summary).toBe('Abrió https://ejemplo.es/cuenta y siguió');
    expect(receipt.summary).not.toContain('secreto123');
    // El NOMBRE de la clave del vault sí puede viajar: es una referencia.
    expect(receipt.data.vaultRef).toBe('site:ejemplo.es:password');
  });

  it('sobrevive a serializar a JSONL y volver, verificando al cargar', () => {
    const c = chain();
    c.append({ taskId: 't1', kind: 'created', summary: 'Tarea creada' });
    c.append({ taskId: 't1', kind: 'done', summary: 'Fin' });

    const restored = ReceiptChain.fromJSONL(c.toJSONL());
    expect(restored.receipts).toEqual(c.receipts);
    expect(restored.headHash).toBe(c.headHash);

    const tampered = c.toJSONL().replace('Tarea creada', 'Tarea inventada');
    expect(() => ReceiptChain.fromJSONL(tampered)).toThrow(/rota/);
  });

  it('recorta resúmenes largos y aplana saltos de línea', () => {
    const summary = sanitizeReceiptSummary(`línea1\nlínea2 ${'x'.repeat(600)}`);
    expect(summary).not.toContain('\n');
    expect(summary.length).toBeLessThanOrEqual(500);
  });
});
