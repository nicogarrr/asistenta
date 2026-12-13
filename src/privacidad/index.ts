export {
  contrasteRatio,
  cssAccesibilidad,
  normalizarPreferencias,
  PALETAS,
  PREFERENCIAS_POR_DEFECTO,
  type PreferenciasAccesibilidad,
} from './accesibilidad.js';
export {
  CATEGORIAS,
  type CategoriaDatos,
  categoriaPorId,
  esRutaSegura,
  type SalidaProveedor,
  type Sensibilidad,
} from './categorias.js';
export {
  aprendizajePausadoEn,
  ControlDatos,
  type Exportacion,
  type Inventario,
  PALABRA_BORRADO,
  type ResultadoBorrado,
} from './control-datos.js';
export { escaparHtml, renderPaginaPrivacidad } from './pagina.js';
export { type DeclaracionSalidas, declaracionSalidas } from './salidas.js';
export {
  type AccionPrivacidad,
  interpretarComandoPrivacidad,
  resumenInventarioParaVoz,
  resumenSalidasParaVoz,
} from './voz.js';
