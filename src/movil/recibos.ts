import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadDatabaseSync } from '../sqlite.js';
import type { PlataformaMovil } from './puente.js';
import { TTL_CLAVE_FINAL_MS } from './run-guard.js';

// 45 s de timeout HTTP + margen para no certificar con una lectura recibida
// mientras un RPC cuyo proceso murió pudiera seguir aún en el puente.
const ASENTAR_ENVIO_MS = 90_000;
const BUSY_MS = 50;
const APPLICATION_ID = 0x4153524d;

export function esIdReciboMovil(id: string | undefined): id is string {
  return typeof id === 'string' && /^recibo-[a-f0-9]{32}$/.test(id);
}

export interface ReciboFinalMovil {
  id: string;
  vence: number;
  desde_lectura: number;
  estado: 'pendiente' | 'verificado';
}

export type ReservaFinalMovil =
  | { tipo: 'reservado'; recibo: ReciboFinalMovil }
  | { tipo: 'duplicado'; recibo: ReciboFinalMovil };

const CAMPO_RECIBO = 'id, vence, desde_lectura, estado';

/**
 * Un recibo local de acción final, no una cola ni un permiso reutilizable.
 * Guarda solo un HMAC, dispositivo, referencia aleatoria, tiempos y estado.
 * La llave se deriva en RAM del token aleatorio ya cargado; ni el token ni
 * destinatario, objetivo, orden, argumentos, pantalla o run_id van a disco.
 *
 * SQLite local serializa la reserva entre procesos. Ante cualquier fallo,
 * la capa que envía tiene que parar: nunca sustituir la reserva por memoria.
 */
export class RecibosFinalesMovil {
  readonly #archivo: string;
  readonly #clave: Buffer;
  readonly #generacion: string;
  readonly #ahora: () => number;

  constructor(archivo: string, token: string, ahora: () => number = Date.now) {
    if (!token.trim()) throw new Error('El registro de recibos requiere la llave del puente.');
    this.#archivo = archivo;
    this.#ahora = ahora;
    this.#clave = createHmac('sha256', token).update('asistenta:movil:recibos:v1').digest();
    this.#generacion = this.#hmac('generacion');
  }

  #hmac(valor: string): string {
    return createHmac('sha256', this.#clave).update(valor).digest('hex');
  }

  #validarVersion(db: DatabaseSync, inicializar: boolean): boolean {
    const id = db.prepare('PRAGMA application_id').get()?.application_id;
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (id === APPLICATION_ID && version === 1) return true;
    if (id !== 0 || version !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      throw new Error('Formato de recibos no reconocido.');
    }
    if (!inicializar) return false;
    db.exec(`
      CREATE TABLE recibos (
        huella TEXT PRIMARY KEY NOT NULL,
        id TEXT UNIQUE NOT NULL,
        plataforma TEXT NOT NULL CHECK (plataforma IN ('iphone', 'android')),
        vence INTEGER NOT NULL,
        desde_lectura INTEGER NOT NULL,
        estado TEXT NOT NULL CHECK (estado IN ('pendiente', 'verificado'))
      ) STRICT;
      CREATE TABLE generacion (id INTEGER PRIMARY KEY CHECK (id = 1), sello TEXT NOT NULL) STRICT;
      PRAGMA application_id = ${APPLICATION_ID};
      PRAGMA user_version = 1;
    `);
    return true;
  }

  #leer<T>(consulta: (db: DatabaseSync) => T): T | undefined {
    if (!statSync(this.#archivo, { throwIfNoEntry: false })) return undefined;
    const Db = loadDatabaseSync();
    const db = new Db(this.#archivo, { readOnly: true });
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; BEGIN;`);
      return this.#validarVersion(db, false) ? consulta(db) : undefined;
    } finally {
      db.close();
    }
  }

  #escribir<T>(operacion: (db: DatabaseSync) => T): T {
    mkdirSync(dirname(this.#archivo), { recursive: true, mode: 0o700 });
    const Db = loadDatabaseSync();
    const db = new Db(this.#archivo);
    try {
      // Mantener una transacción corta; EXTRA también sincroniza el borrado
      // del journal de rollback. No se toca el teléfono hasta el COMMIT.
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA synchronous = EXTRA; BEGIN IMMEDIATE;`);
      this.#validarVersion(db, true);
      const resultado = operacion(db);
      db.exec('COMMIT;');
      return resultado;
    } finally {
      // SQLite revierte una transacción abierta cuando se cierra la conexión.
      db.close();
    }
  }

  #hayGeneracionDistinta(db: DatabaseSync, ahora: number): boolean {
    const sello = db.prepare('SELECT sello FROM generacion WHERE id = 1').get()?.sello;
    return (
      sello !== this.#generacion &&
      db.prepare('SELECT 1 FROM recibos WHERE vence > ? LIMIT 1').get(ahora) !== undefined
    );
  }

  consultar(claveAccion: string): ReciboFinalMovil | undefined {
    const ahora = this.#ahora();
    return this.#leer((db) => {
      if (this.#hayGeneracionDistinta(db, ahora)) {
        throw new Error('La llave del puente cambió y quedan recibos activos.');
      }
      return db
        .prepare(`SELECT ${CAMPO_RECIBO} FROM recibos WHERE huella = ? AND vence > ?`)
        .get(this.#hmac(`gesto:${claveAccion}`), ahora) as ReciboFinalMovil | undefined;
    });
  }

  reservar(plataforma: PlataformaMovil, claveAccion: string): ReservaFinalMovil {
    return this.#escribir((db) => {
      const ahora = this.#ahora();
      // La rotación no borra el cerrojo de un intento anterior. Si aún
      // queda un recibo, se permiten lecturas pero no nuevas acciones finales.
      if (this.#hayGeneracionDistinta(db, ahora)) {
        throw new Error('La llave del puente cambió y quedan recibos activos.');
      }
      db.prepare('DELETE FROM recibos WHERE vence <= ?').run(ahora);
      db.prepare(
        'INSERT INTO generacion VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET sello = excluded.sello',
      ).run(this.#generacion);
      const huella = this.#hmac(`gesto:${claveAccion}`);
      const previo = db
        .prepare(`SELECT ${CAMPO_RECIBO} FROM recibos WHERE huella = ?`)
        .get(huella) as ReciboFinalMovil | undefined;
      if (previo) return { tipo: 'duplicado', recibo: previo };
      const recibo: ReciboFinalMovil = {
        id: `recibo-${randomUUID().replaceAll('-', '')}`,
        vence: ahora + TTL_CLAVE_FINAL_MS,
        desde_lectura: ahora + ASENTAR_ENVIO_MS,
        estado: 'pendiente',
      };
      db.prepare('INSERT INTO recibos VALUES (?, ?, ?, ?, ?, ?)').run(
        huella,
        recibo.id,
        plataforma,
        recibo.vence,
        recibo.desde_lectura,
        recibo.estado,
      );
      return { tipo: 'reservado', recibo };
    });
  }

  completar(id: string, entrega: 'hecho' | 'no-enviado' | 'desconocido'): void {
    this.#escribir((db) => {
      if (entrega === 'no-enviado') {
        db.prepare("DELETE FROM recibos WHERE id = ? AND estado = 'pendiente'").run(id);
      } else {
        const ahora = this.#ahora();
        db.prepare(`
          UPDATE recibos
          SET vence = MAX(vence, ?),
              desde_lectura = CASE WHEN ? = 'hecho' THEN MIN(desde_lectura, ?) ELSE desde_lectura END
          WHERE id = ? AND vence > ? AND estado = 'pendiente'
        `).run(ahora + TTL_CLAVE_FINAL_MS, entrega, ahora, id, ahora);
      }
    });
  }

  // Referencia de otro dominio: no es un run_id, no se puede presentar
  // a prepararLectura ni permite cambiar el recibo. No se guarda su id en kv.
  vincularPasoIphone(id: string, paso: string): string | undefined {
    if (!esIdReciboMovil(id) || !/^[a-f0-9]{64}$/.test(paso)) return;
    return this.#hmac(`panel:iphone:v1:${paso}:${id}`);
  }

  /** Solo SELECT en la base existente. No enumera ids al panel, ni certifica una entrega. */
  consultarPasoIphone(vinculo: string, paso: string): ReciboFinalMovil['estado'] | undefined {
    if (!/^[a-f0-9]{64}$/.test(vinculo) || !/^[a-f0-9]{64}$/.test(paso)) return;
    return this.#leer((db) => {
      const ahora = this.#ahora();
      if (this.#hayGeneracionDistinta(db, ahora)) return;
      // Buscar por HMAC, sin recuperar en claro la referencia en el otro almacén.
      // Si no se puede establecer una correspondencia única, no dar ninguna.
      const filas = db
        .prepare(
          "SELECT id, estado, vence FROM recibos WHERE plataforma = 'iphone' AND vence > ? LIMIT 65",
        )
        .all(ahora);
      if (filas.length > 64) return;
      const coincidencias = filas.filter(
        (r) => typeof r.id === 'string' && this.vincularPasoIphone(r.id, paso) === vinculo,
      );
      const fila = coincidencias[0];
      if (
        coincidencias.length !== 1 ||
        typeof fila?.vence !== 'number' ||
        fila.vence <= this.#ahora()
      )
        return;
      if (fila.estado === 'verificado' || fila.estado === 'pendiente') return fila.estado;
    });
  }

  pendientes(plataforma: PlataformaMovil): ReciboFinalMovil[] {
    return (
      this.#leer(
        (db) =>
          db
            .prepare(`
              SELECT ${CAMPO_RECIBO} FROM recibos
              WHERE plataforma = ? AND vence > ? AND estado = 'pendiente'
              ORDER BY vence DESC LIMIT 10
            `)
            .all(plataforma, this.#ahora()) as unknown as ReciboFinalMovil[],
      ) ?? []
    );
  }

  /** Fija el recibo ANTES del RPC de lectura; solo se llama al cierre si hubo evidencia. */
  prepararLectura(
    plataforma: PlataformaMovil,
    id: string,
    runVivo = false,
  ): (() => boolean) | undefined {
    const ahora = this.#ahora();
    const previo = this.#leer(
      (db) =>
        db
          .prepare(`SELECT ${CAMPO_RECIBO} FROM recibos WHERE id = ? AND plataforma = ?`)
          .get(id, plataforma) as ReciboFinalMovil | undefined,
    );
    // No resucita un recibo vencido ni permite un gesto. Una lectura válida
    // del run que sigue vivo puede cerrar su estado local, incluso si otro
    // proceso ya confirmó el recibo o este caducó durante una pausa humana.
    if (!previo || previo.vence <= ahora || previo.estado === 'verificado') {
      return runVivo ? () => true : undefined;
    }
    if (previo.desde_lectura > ahora) return undefined;
    return () =>
      this.#escribir((db) => {
        const recibido = this.#ahora();
        return (
          db
            .prepare(`
          UPDATE recibos SET estado = 'verificado'
          WHERE id = ? AND plataforma = ? AND desde_lectura <= ? AND vence > ? AND estado = 'pendiente'
        `)
            .run(id, plataforma, recibido, recibido).changes === 1
        );
      });
  }
}
