/**
 * Tarjetas de aprobación ligadas a referencias del vault.
 *
 * Cuando una acción necesita un secreto (rellenar un login, pagar), la tarjeta
 * que ve Nicolás nombra la REFERENCIA del vault (`site:ejemplo.es:password`),
 * el origen exacto donde se usaría y para qué — nunca el valor. El valor no
 * entra en este módulo ni de paso: el tipo no tiene campo para él y en runtime
 * se rechaza cualquier objeto que traiga `value`/`secret`/`password`/… Así el
 * valor no puede acabar en el chat, en el panel ni en los logs por esta vía.
 *
 * La tarjeta lleva además un `bindingHash` que ata aprobación + herramienta +
 * acción + origen + referencias + caducidad. Si algo cambia entre que se pide
 * y se resuelve (otro sitio, otra clave, otra acción), la verificación falla y
 * la aprobación no vale para eso: hay que pedir otra tarjeta.
 */
import { timingSafeEqual } from 'node:crypto';
import { canonicalJson, sanitizeReceiptSummary, sha256Hex } from '../core/receipt-chain.js';

/** Referencia a un secreto del vault: nombre de clave y para qué se usaría. Sin valor. */
export interface VaultRef {
  /** Nombre de la clave en el vault, p. ej. `site:ejemplo.es:password`. */
  key: string;
  /** Etiqueta legible opcional («Contraseña de ejemplo.es»). */
  label?: string;
  /** Para qué se usaría en esta acción («rellenar el campo de contraseña»). */
  purpose: string;
}

/** Forma de las claves del vault (convención `site:<dominio>:<campo>` incluida). */
export const VAULT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const FORBIDDEN_REF_FIELD =
  /^(value|secret|password|token|credential|api[-_]?key|private[-_]?key)$/i;

/**
 * Valida referencias del vault y devuelve copias limpias (solo key/label/purpose).
 * Lanza si alguna trae un valor: eso es un bug del caller y debe fallar cerrado,
 * no «limpiarse» en silencio dejando el valor rondando por memoria y logs.
 */
export function assertVaultRefs(refs: readonly VaultRef[] | undefined): VaultRef[] {
  const out: VaultRef[] = [];
  for (const ref of refs ?? []) {
    for (const field of Object.keys(ref as unknown as Record<string, unknown>)) {
      if (FORBIDDEN_REF_FIELD.test(field)) {
        throw new Error(
          `Referencia vault rechazada: trae el campo «${field}». Las tarjetas solo llevan el nombre de la clave, nunca el valor.`,
        );
      }
    }
    if (!VAULT_KEY_PATTERN.test(ref.key ?? '')) {
      throw new Error(
        `Referencia vault rechazada: clave «${String(ref.key)}» no tiene forma de clave del vault.`,
      );
    }
    if (!ref.purpose?.trim()) {
      throw new Error(`Referencia vault rechazada: «${ref.key}» no dice para qué se usaría.`);
    }
    out.push({
      key: ref.key,
      ...(ref.label?.trim() ? { label: sanitizeReceiptSummary(ref.label) } : {}),
      purpose: sanitizeReceiptSummary(ref.purpose),
    });
  }
  return out;
}

/**
 * Origen exacto y nada más: `https://ejemplo.es`. Sin ruta, sin query, sin
 * credenciales incrustadas — eso es lo que se le enseña a Nicolás y lo que ata
 * el binding. Devuelve el origen normalizado o lanza.
 */
export function assertOrigin(origin: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`Origen no válido: «${origin}»`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Origen no válido: solo http(s), recibido «${url.protocol}»`);
  }
  if (url.username || url.password) {
    throw new Error('Origen rechazado: lleva credenciales incrustadas en la URL.');
  }
  return url.origin;
}

export interface VaultApprovalCardInput {
  approvalId: string;
  tool: string;
  /** Acción concreta que se aprobaría («Enviar el formulario de acceso»). */
  action: string;
  /** Origen exacto donde se usaría el secreto. */
  origin: string;
  vaultRefs: readonly VaultRef[];
  expiresAt: number;
}

export interface VaultApprovalCard {
  approvalId: string;
  tool: string;
  action: string;
  origin: string;
  vaultRefs: VaultRef[];
  expiresAt: number;
  /** Ata aprobación+tool+acción+origen+referencias+caducidad. */
  bindingHash: string;
  /** Texto para el chat/panel: referencias y origen, jamás valores. */
  text: string;
  /** Una línea segura para logs. */
  logLine: string;
}

function bindingHashOf(
  input: Omit<VaultApprovalCardInput, 'vaultRefs'> & { vaultRefs: VaultRef[] },
): string {
  return sha256Hex(
    canonicalJson({
      approvalId: input.approvalId,
      tool: input.tool,
      action: input.action,
      origin: input.origin,
      vaultKeys: input.vaultRefs.map((r) => r.key).sort(),
      expiresAt: input.expiresAt,
    }),
  );
}

export function buildVaultApprovalCard(input: VaultApprovalCardInput): VaultApprovalCard {
  const vaultRefs = assertVaultRefs(input.vaultRefs);
  if (vaultRefs.length === 0) {
    throw new Error('Tarjeta vault rechazada: no nombra ninguna referencia del vault.');
  }
  const origin = assertOrigin(input.origin);
  const action = sanitizeReceiptSummary(input.action);
  const bindingHash = bindingHashOf({ ...input, action, origin, vaultRefs });
  const refLines = vaultRefs.map(
    (ref) => `• ${ref.label ?? ref.key} — clave del vault «${ref.key}», para ${ref.purpose}`,
  );
  const text = [
    `🔐 Aprobación con secreto del vault`,
    `Acción: ${action}`,
    `Sitio: ${origin}`,
    ...refLines,
    'El valor nunca sale del vault ni aparece en este chat: solo se rellena en el sitio indicado si apruebas.',
  ].join('\n');
  const logLine =
    `vault-approval id=${input.approvalId} tool=${input.tool} origin=${origin} ` +
    `refs=${vaultRefs.map((r) => r.key).join(',')} binding=${bindingHash.slice(0, 12)}`;
  return {
    approvalId: input.approvalId,
    tool: input.tool,
    action,
    origin,
    vaultRefs,
    expiresAt: input.expiresAt,
    bindingHash,
    text,
    logLine,
  };
}

/**
 * ¿Sigue siendo esta tarjeta la que se pidió? Recomputa el binding con lo que
 * se va a ejecutar de verdad; si el origen, la acción o las claves cambiaron,
 * devuelve false y la aprobación no debe usarse.
 */
export function verifyVaultApprovalCard(
  card: VaultApprovalCard,
  expected: VaultApprovalCardInput,
): boolean {
  try {
    const vaultRefs = assertVaultRefs(expected.vaultRefs);
    const recomputed = bindingHashOf({
      ...expected,
      action: sanitizeReceiptSummary(expected.action),
      origin: assertOrigin(expected.origin),
      vaultRefs,
    });
    const a = Buffer.from(card.bindingHash, 'utf8');
    const b = Buffer.from(recomputed, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
