import { describe, expect, it } from 'vitest';
import { chatKey } from '../src/channels/types.js';
import { panelScopeVisible } from '../src/webui/next-up.js';

const DUENO = 42;
const real = (chatId: string, threadId?: string, account = 'main') =>
  chatKey({ channel: 'telegram', account, chatId, threadId });

describe('panelScopeVisible con las claves reales (channel:account:chatId[:hilo][#nombre])', () => {
  it('el privado del dueño, con la cuenta por defecto, con hilo de Telegram o con nombre de hilo', () => {
    expect(panelScopeVisible(real('42'), DUENO)).toBe(true);
    expect(panelScopeVisible(`${real('42')}#main`, DUENO)).toBe(true);
    expect(panelScopeVisible(`${real('42')}#viaje`, DUENO)).toBe(true);
    expect(panelScopeVisible(real('42', '7'), DUENO)).toBe(true);
    expect(panelScopeVisible(`${real('42', '7')}#main`, DUENO)).toBe(true);
    expect(panelScopeVisible(real('42', undefined, 'bot2'), DUENO)).toBe(true);
  });

  it('un grupo (id negativo), otro usuario o un prefijo parecido, no', () => {
    expect(panelScopeVisible(real('-100123'), DUENO)).toBe(false);
    expect(panelScopeVisible(`${real('-100123', '5')}#main`, DUENO)).toBe(false);
    expect(panelScopeVisible(real('43'), DUENO)).toBe(false);
    expect(panelScopeVisible(real('420'), DUENO)).toBe(false);
    expect(panelScopeVisible(real('4'), DUENO)).toBe(false);
    expect(panelScopeVisible(`${real('43')}#42`, DUENO)).toBe(false);
  });

  it('solo Telegram, y sin dueño no se ve nada', () => {
    expect(panelScopeVisible('whatsapp:main:42', DUENO)).toBe(false);
    expect(panelScopeVisible(real('42'), undefined)).toBe(false);
    expect(panelScopeVisible(real('42'), null)).toBe(false);
    expect(panelScopeVisible(real('42'), '')).toBe(false);
  });

  it('lo de siempre sigue igual: telegram:dm:<id>, local', () => {
    expect(panelScopeVisible('telegram:dm:42#main', DUENO)).toBe(true);
    expect(panelScopeVisible('telegram:dm:420', DUENO)).toBe(false);
    expect(panelScopeVisible('local', undefined)).toBe(true);
  });

  it('la forma antigua telegram:group:<id> no es un privado aunque el id coincida', () => {
    expect(panelScopeVisible('telegram:group:42#main', DUENO)).toBe(false);
    expect(panelScopeVisible('telegram:group:42', DUENO)).toBe(false);
  });

  it('el dueño dado como texto también casa', () => {
    expect(panelScopeVisible(real('42'), '42')).toBe(true);
  });

  it('un nombre de cuenta o un hilo con dos puntos o almohadilla no engañan', () => {
    expect(panelScopeVisible('telegram:x:y:42', DUENO)).toBe(false);
    expect(panelScopeVisible('telegram:main:43#42', DUENO)).toBe(false);
    expect(panelScopeVisible('telegram:main:42x', DUENO)).toBe(false);
    expect(panelScopeVisible('telegram:main:42:abc', DUENO)).toBe(false);
  });
});
