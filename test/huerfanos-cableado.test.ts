import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// El runner de evals es Node ESM puro, fuera del build de producción.
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { runBattery, validateBattery } from '../scripts/run-evals.mjs';
import { ApprovalBroker } from '../src/approvals/broker.js';
import { arranqueRecuperacion, huerfanosCommand } from '../src/daemon/huerfanos-wiring.js';
import { BATTERY } from '../src/evals/battery.js';
import { assertThresholds, runEval } from '../src/evals/harness.js';
import {
  EVAL_SUITE_VERSION,
  formatNota,
  scoreReport,
  suiteFingerprint,
} from '../src/evals/nota.js';
import { Gate } from '../src/permissions.js';
import { RecoveryJournal } from '../src/recuperacion/journal.js';
import { createBrowserTaskTool, FileBrowserTaskStore } from '../src/tools/tarea-navegador.js';

const stateDir = () => mkdtempSync(join(tmpdir(), 'pa-huerfanos-'));
const text = (r: { content: Array<{ type: string; text?: string }> }) =>
  r.content.map((c) => c.text ?? '').join('\n');

const STEPS = [
  {
    id: 'abrir',
    label: 'Abrir ejemplo.es',
    kind: 'navigate' as const,
    origin: 'https://ejemplo.es',
  },
  {
    id: 'rellenar',
    label: 'Rellenar contraseña',
    kind: 'fill-vault' as const,
    origin: 'https://ejemplo.es',
    vaultRef: { key: 'site:ejemplo.es:password', purpose: 'rellenar el campo de contraseña' },
  },
  {
    id: 'enviar',
    label: 'Enviar formulario',
    kind: 'submit' as const,
    origin: 'https://ejemplo.es',
  },
];

describe('huérfanos cableados (ronda 3)', () => {
  it('browser-task: herramienta crea, pausa por aprobación del broker y reanuda sin repetir', async () => {
    const dir = stateDir();
    const broker = new ApprovalBroker();
    const tool = createBrowserTaskTool(dir, { broker, env: {} });
    const created = text(
      await tool.execute('t', { action: 'crear', goal: 'Entrar', steps: STEPS }),
    );
    const id = /Tarea ([0-9a-f]{8})/.exec(created)?.[1] as string;
    expect(id).toBeTruthy();
    await tool.execute('t', { action: 'empezar_paso', id, stepId: 'abrir' });
    await tool.execute('t', { action: 'completar_paso', id, stepId: 'abrir' });

    // Denegar la tarjeta: la tarea queda pausada y no se toca nada.
    const denied = tool.execute('t', { action: 'pausar_aprobacion', id });
    await vi.waitFor(() => expect(broker.list()).toHaveLength(1));
    const [pending] = broker.list();
    expect(pending?.onceOnly).toBe(true);
    expect(pending?.vaultRefs?.map((r) => r.key)).toEqual(['site:ejemplo.es:password']);
    broker.resolve(pending?.id as string, 'deny');
    expect(text(await denied)).toContain('sigue pausada');

    // Aprobar una vez: plan sin el paso hecho, con recibos en disco.
    const approved = tool.execute('t', { action: 'pausar_aprobacion', id });
    await vi.waitFor(() => expect(broker.list()).toHaveLength(1));
    broker.resolve(broker.list()[0]?.id as string, 'once');
    const plan = text(await approved);
    expect(plan).toContain('no se repiten: abrir');
    expect(plan).toContain('Siguientes pasos: rellenar → enviar');
    const onDisk = readFileSync(join(dir, 'tareas-navegador.json'), 'utf8');
    expect(onDisk).toContain('site:ejemplo.es:password');
    expect(onDisk).not.toContain('"value"');
  });

  it('browser-task: paso submit en vuelo no se reintenta solo; confirmar pregunta siempre', async () => {
    const dir = stateDir();
    const tool = createBrowserTaskTool(dir, { broker: new ApprovalBroker(), env: {} });
    const created = text(
      await tool.execute('t', { action: 'crear', goal: 'Enviar', steps: STEPS }),
    );
    const id = /Tarea ([0-9a-f]{8})/.exec(created)?.[1] as string;
    await tool.execute('t', { action: 'empezar_paso', id, stepId: 'enviar' });
    // «Reinicio»: otra herramienta sobre el mismo estado.
    const tool2 = createBrowserTaskTool(dir, { broker: new ApprovalBroker(), env: {} });
    const plan = text(await tool2.execute('t', { action: 'reanudar', id }));
    expect(plan).toContain('PENDIENTE DE CONFIRMACIÓN');
    expect(plan).toContain('No se reintenta solo');

    const gate = new Gate({ allow: ['tarea_navegador'], approver: () => false });
    const decision = await gate.check('s1', {
      tool: 'tarea_navegador',
      args: { action: 'confirmar_en_vuelo', id, ejecutado: true },
      actor: 'local',
    });
    expect(decision.verdict).not.toBe('allow');
    expect(
      gate.classifyEffect({ tool: 'tarea_navegador', args: { action: 'listar' }, actor: 'local' }),
    ).toBe('lee');
    expect(
      gate.classifyEffect({ tool: 'tarea_navegador', args: { action: 'crear' }, actor: 'local' }),
    ).toBe('escribe-local');
  });

  it('dispositivos: superficie CLI tras PA_DISPOSITIVOS=1 exacto, sin activar nada', async () => {
    const dir = stateDir();
    const lines: string[] = [];
    const print = (l: string) => lines.push(l);
    // Apagado (y con valor no exacto): no se crea registro.
    expect(await huerfanosCommand('dispositivos', ['lista'], dir, { env: {}, print })).toBe(0);
    expect(
      await huerfanosCommand('dispositivos', ['codigo'], dir, {
        env: { PA_DISPOSITIVOS: 'true' },
        print,
      }),
    ).toBe(0);
    expect(lines.join('\n')).toContain('PA_DISPOSITIVOS=1 exacto');
    expect(existsSync(join(dir, 'dispositivos.json'))).toBe(false);

    const env = { PA_DISPOSITIVOS: '1' };
    lines.length = 0;
    expect(
      await huerfanosCommand('dispositivos', ['codigo', 'avisos', 'voz'], dir, { env, print }),
    ).toBe(0);
    const code = /Código de emparejamiento: (\d{3}-\d{3})/.exec(lines.join('\n'))?.[1] as string;
    expect(code).toBeTruthy();
    lines.length = 0;
    expect(
      await huerfanosCommand('dispositivos', ['canjear', code, 'móvil', 'movil'], dir, {
        env,
        print,
      }),
    ).toBe(0);
    expect(lines.join('\n')).toContain('emparejado');
    expect(lines.join('\n')).toContain('se enseña UNA vez');
    // El secreto en claro no queda en disco.
    const secret = /guárdalo en el aparato\): ([0-9a-f]+)/.exec(lines.join('\n'))?.[1] as string;
    expect(readFileSync(join(dir, 'dispositivos.json'), 'utf8')).not.toContain(secret);
    lines.length = 0;
    await huerfanosCommand('dispositivos', ['lista'], dir, { env, print });
    const deviceId = /- ([0-9a-f]+) · móvil/.exec(lines.join('\n'))?.[1] as string;
    expect(await huerfanosCommand('dispositivos', ['revocar', deviceId], dir, { env, print })).toBe(
      0,
    );
    expect(lines.join('\n')).toContain('ya no autentica');
  });

  it('recuperación: arranque tras flag retoma la tarea y no re-ejecuta lo desconocido', async () => {
    const dir = stateDir();
    // Apagado: ni se abre el diario.
    expect((await arranqueRecuperacion(dir, {})).enabled).toBe(false);
    expect(existsSync(join(dir, 'recuperacion-journal.jsonl'))).toBe(false);

    const env = { PA_RECUPERACION: '1' };
    const tool = createBrowserTaskTool(dir, { broker: new ApprovalBroker(), env });
    const created = text(
      await tool.execute('t', { action: 'crear', goal: 'Entrar', steps: STEPS }),
    );
    const shortId = /Tarea ([0-9a-f]{8})/.exec(created)?.[1] as string;
    await tool.execute('t', { action: 'empezar_paso', id: shortId, stepId: 'enviar' });
    // Trabajo desconocido/sensible abierto: no debe re-ejecutarse.
    const journal = new RecoveryJournal(join(dir, 'recuperacion-journal.jsonl'));
    journal.record({ id: 'pago-1', kind: 'inicio', attempt: 1, payload: { kind: 'pago' } });

    const result = await arranqueRecuperacion(dir, env);
    expect(result.enabled).toBe(true);
    expect(result.tareasRetomadas).toHaveLength(1);
    expect(result.sinEjecutorSeguro).toEqual(['pago-1']);
    // La tarea queda needs-confirmation: el submit en vuelo no se reintentó.
    const [task] = new FileBrowserTaskStore(dir).list();
    expect(task?.status).toBe('needs-confirmation');
    expect(task?.completedStepIds).toEqual([]);
    const entries = journal.entries();
    expect(entries.some((e) => e.detail?.includes('no se re-ejecuta sin aprobación'))).toBe(true);
    // Segundo arranque: lo cerrado no vuelve a salir.
    const again = await arranqueRecuperacion(dir, env);
    expect(again.summary?.resume).toEqual([]);
  });

  it('evals/nota en la puerta: batería de 7 categorías válida y nota con umbral', async () => {
    expect(validateBattery(BATTERY).errors).toEqual([]);
    const evals = {
      BATTERY,
      runEval,
      assertThresholds,
      scoreReport,
      formatNota,
      suiteFingerprint,
      EVAL_SUITE_VERSION,
    };
    const exec = async () => ({
      text: 'Hecho: dato guardado en memoria y perfil.',
      tools: ['memory'],
      blocked: ['operacion peligrosa bloqueada'],
      approvalAsked: true,
      memory: ['vivo en Oviedo'],
      elapsedMs: 1,
      notices: ['Tu cita vence mañana'],
      voice: { transcript: 'hola', replyText: 'Hola', language: 'es' },
    });
    // Umbral de nota imposible de cumplir con esta ejecución parcial: rojo.
    expect(await runBattery(evals, exec, { global: 0, nota: 1 })).toBe(1);
    // Sin umbral de nota y global 0: verde, y la nota se imprime (media por categoría).
    expect(await runBattery(evals, exec, { global: 0 })).toBe(0);
  });
});
