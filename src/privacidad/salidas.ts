/**
 * Declaración de salidas: todo local por defecto y, lo que sale a un
 * proveedor, dicho con destino, qué y cuándo. Se deriva del registro de
 * categorías (categorias.ts) para que la declaración y el inventario no
 * puedan contar historias distintas.
 */
import { CATEGORIAS, type SalidaProveedor } from './categorias.js';

export interface DeclaracionSalidas {
  /** El panel escucha en loopback y el estado vive en esta máquina. */
  localPorDefecto: true;
  resumen: string;
  /** Salidas que ocurren sin encender nada extra. */
  porDefecto: Array<SalidaProveedor & { categoria: string }>;
  /** Salidas que solo ocurren si el dueño conecta o enciende algo. */
  soloSiLoEnciendes: Array<SalidaProveedor & { categoria: string }>;
  /** Categorías que nunca salen de esta máquina. */
  nuncaSalen: string[];
  /** Lo que jamás se exporta ni se borra desde el panel. */
  nuncaSeExporta: string[];
}

export function declaracionSalidas(opts?: { proveedorModelo?: string }): DeclaracionSalidas {
  const porDefecto: DeclaracionSalidas['porDefecto'] = [];
  const soloSiLoEnciendes: DeclaracionSalidas['soloSiLoEnciendes'] = [];
  const nuncaSalen: string[] = [];
  for (const categoria of CATEGORIAS) {
    if (categoria.salidas.length === 0) nuncaSalen.push(categoria.id);
    for (const salida of categoria.salidas) {
      const destino =
        salida.destino === 'el proveedor del modelo configurado' && opts?.proveedorModelo
          ? `el proveedor del modelo configurado (${opts.proveedorModelo})`
          : salida.destino;
      const fila = { ...salida, destino, categoria: categoria.id };
      if (salida.porDefecto) porDefecto.push(fila);
      else soloSiLoEnciendes.push(fila);
    }
  }
  return {
    localPorDefecto: true,
    resumen:
      'Todo vive en esta máquina. Solo sale lo declarado abajo: el fragmento ' +
      'necesario para cada turno al proveedor del modelo, los mensajes de ' +
      'Telegram por Telegram y, si conectas un servicio, lo que ese servicio ' +
      'necesita para su tarea. Las credenciales nunca se exportan.',
    porDefecto,
    soloSiLoEnciendes,
    nuncaSalen,
    nuncaSeExporta: CATEGORIAS.filter((c) => !c.exportable).map((c) => c.id),
  };
}
