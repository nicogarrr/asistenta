import { describe, expect, it } from 'vitest';
import { ApprovalBroker } from '../src/approvals/broker.js';
import {
  assertVaultRefs,
  buildVaultApprovalCard,
  type VaultRef,
  verifyVaultApprovalCard,
} from '../src/approvals/vault-card.js';

const REF: VaultRef = {
  key: 'site:ejemplo.es:password',
  label: 'Contraseña de ejemplo.es',
  purpose: 'rellenar el campo de contraseña',
};

function cardInput(overrides: Record<string, unknown> = {}) {
  return {
    approvalId: 'ap-1',
    tool: 'browser',
    action: 'Enviar el formulario de acceso',
    origin: 'https://ejemplo.es/login?next=/cuenta',
    vaultRefs: [REF],
    expiresAt: 9_999_999,
    ...overrides,
  };
}

describe('tarjeta de aprobación ligada al vault', () => {
  it('enseña referencia, origen exacto y propósito, sin ningún valor', () => {
    const card = buildVaultApprovalCard(cardInput());
    expect(card.origin).toBe('https://ejemplo.es');
    expect(card.text).toContain('site:ejemplo.es:password');
    expect(card.text).toContain('https://ejemplo.es');
    expect(card.text).not.toContain('next=/cuenta');
    expect(card.logLine).toContain('refs=site:ejemplo.es:password');
    expect(card.bindingHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rechaza referencias que traen el valor, claves raras y orígenes con credenciales', () => {
    expect(() => assertVaultRefs([{ ...REF, value: 'hunter2' } as VaultRef])).toThrow(
      /nunca el valor/,
    );
    expect(() => assertVaultRefs([{ key: 'con espacios', purpose: 'x' }])).toThrow(
      /forma de clave/,
    );
    expect(() => assertVaultRefs([{ key: 'site:ejemplo.es:password', purpose: ' ' }])).toThrow(
      /para qué/,
    );
    expect(() =>
      buildVaultApprovalCard(cardInput({ origin: 'https://user:pass@ejemplo.es' })),
    ).toThrow(/credenciales incrustadas/);
    expect(() => buildVaultApprovalCard(cardInput({ vaultRefs: [] }))).toThrow(
      /ninguna referencia/,
    );
  });

  it('el binding ata la tarjeta: cambiar sitio, acción o clave la invalida', () => {
    const card = buildVaultApprovalCard(cardInput());
    expect(verifyVaultApprovalCard(card, cardInput())).toBe(true);
    expect(verifyVaultApprovalCard(card, cardInput({ origin: 'https://otro-sitio.es' }))).toBe(
      false,
    );
    expect(verifyVaultApprovalCard(card, cardInput({ action: 'Pagar 500 €' }))).toBe(false);
    expect(
      verifyVaultApprovalCard(
        card,
        cardInput({ vaultRefs: [{ key: 'site:ejemplo.es:tarjeta', purpose: 'pagar' }] }),
      ),
    ).toBe(false);
    expect(verifyVaultApprovalCard(card, cardInput({ approvalId: 'ap-2' }))).toBe(false);
  });

  it('el broker guarda solo la referencia y falla cerrado si llega un valor', () => {
    const broker = new ApprovalBroker();
    const approval = broker.register({
      tool: 'browser',
      reason: 'login con secreto del vault',
      question: '¿Relleno la contraseña en ejemplo.es?',
      vaultRefs: [REF],
      bindingHash: 'abc123',
      resolve: () => {},
    });
    expect(approval.vaultRefs).toEqual([REF]);
    expect(JSON.stringify(approval)).not.toContain('hunter2');

    expect(() =>
      broker.register({
        tool: 'browser',
        reason: 'x',
        question: 'x',
        vaultRefs: [{ ...REF, secret: 'hunter2' } as VaultRef],
        resolve: () => {},
      }),
    ).toThrow(/nunca el valor/);
    expect(broker.size).toBe(1);
  });
});
