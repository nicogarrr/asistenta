/**
 * Onboarding + doctor + auditoría de seguridad estilo OpenClaw.
 * Ver docs/openclaw-onboarding.md. Módulo puro: no lee disco, ni red, ni
 * secretos. El cableado de comandos vive en `src/integracion/onboarding-cli.ts`.
 */

export type { DoctorCheck, EstadoCheck, InformeDoctor } from './doctor.js';
export { renderDoctor, runDoctor } from './doctor.js';
export type { Hallazgo, ResumenAuditoria, Severidad } from './security-audit.js';
export {
  assessToken,
  esHostLocal,
  renderSecurityAudit,
  resumenAuditoria,
  securityAudit,
  snapshotFromEnv,
} from './security-audit.js';
export type { Canal, ConfigSnapshot, TokenAssessment } from './types.js';
export { CANALES, snapshotSeguro } from './types.js';
export type { DescripcionPaso, EstadoWizard, PasoWizard, RespuestasWizard } from './wizard.js';
export {
  aplicarRespuesta,
  descripcionPaso,
  envSugerido,
  estadoInicial,
  PASOS_WIZARD,
  pasoActual,
  pasoAtras,
  progresoWizard,
  resumenWizard,
  snapshotDesdeWizard,
  wizardTerminado,
} from './wizard.js';
