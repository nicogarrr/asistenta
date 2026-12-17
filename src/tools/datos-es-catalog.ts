// GENERADO por scripts/gen-datos-es-catalog.py: no editar a mano.
// Fuente de los nombres: https://reforma-digital.es/developers/instinct.md (copia leída a mano).
// Solo nombres, tipos y listas cerradas; ninguna descripción de la página.
export type DatosEsTipo = 'texto' | 'entero' | 'numero' | 'fecha' | 'bool' | 'enum' | 'json';
export interface DatosEsParam {
  n: string;
  t: DatosEsTipo;
  r: boolean;
  v?: string[];
}
export const DATOS_ES_CATALOGO: Readonly<
  Record<string, Readonly<Record<string, readonly DatosEsParam[]>>>
> = {
  congreso: {
    indice_congreso: [],
    buscar_votaciones: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'legislatura',
        t: 'texto',
        r: false,
      },
      {
        n: 'desde',
        t: 'fecha',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    ver_votacion: [
      {
        n: 'id',
        t: 'texto',
        r: true,
      },
      {
        n: 'legislatura',
        t: 'texto',
        r: false,
      },
    ],
    buscar_preguntas: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'legislatura',
        t: 'texto',
        r: false,
      },
      {
        n: 'desde',
        t: 'fecha',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
      {
        n: 'estado',
        t: 'texto',
        r: false,
      },
    ],
    buscar_sesiones: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'legislatura',
        t: 'texto',
        r: false,
      },
      {
        n: 'desde',
        t: 'fecha',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    ver_sesion: [
      {
        n: 'id',
        t: 'texto',
        r: true,
      },
      {
        n: 'legislatura',
        t: 'texto',
        r: false,
      },
    ],
    ver_conjunto: [
      {
        n: 'ruta',
        t: 'texto',
        r: true,
      },
    ],
  },
  renfe: {
    find_stations: [
      {
        n: 'query',
        t: 'texto',
        r: true,
      },
      {
        n: 'limit',
        t: 'entero',
        r: false,
      },
    ],
    search_trains: [
      {
        n: 'origin',
        t: 'texto',
        r: true,
      },
      {
        n: 'destination',
        t: 'texto',
        r: true,
      },
      {
        n: 'date',
        t: 'texto',
        r: false,
      },
      {
        n: 'after',
        t: 'texto',
        r: false,
      },
      {
        n: 'arrive_by',
        t: 'texto',
        r: false,
      },
      {
        n: 'include_fares',
        t: 'bool',
        r: false,
      },
      {
        n: 'limit',
        t: 'entero',
        r: false,
      },
    ],
    train_status: [
      {
        n: 'train',
        t: 'texto',
        r: true,
      },
    ],
    list_delays: [
      {
        n: 'train',
        t: 'texto',
        r: false,
      },
    ],
  },
  boe: {
    sumario_boe: [
      {
        n: 'fecha',
        t: 'fecha',
        r: true,
      },
      {
        n: 'seccion',
        t: 'enum',
        r: false,
        v: ['1', '3', '4', '2A', '2B', '5A', '5B', '5C', 'T'],
      },
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
    ],
    buscar_legislacion: [
      {
        n: 'q',
        t: 'texto',
        r: true,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    indice_norma: [
      {
        n: 'id',
        t: 'texto',
        r: true,
      },
    ],
    ver_bloque: [
      {
        n: 'id',
        t: 'texto',
        r: true,
      },
      {
        n: 'bloque',
        t: 'texto',
        r: true,
      },
    ],
  },
  ine: {
    buscar_operacion: [
      {
        n: 'q',
        t: 'texto',
        r: true,
      },
    ],
    buscar_tabla: [
      {
        n: 'operacion',
        t: 'texto',
        r: true,
      },
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
    ],
    datos_tabla: [
      {
        n: 'tabla',
        t: 'entero',
        r: true,
      },
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
    datos_serie: [
      {
        n: 'codigo',
        t: 'texto',
        r: true,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
  },
  eustat: {
    buscar_tabla: [
      {
        n: 'q',
        t: 'texto',
        r: true,
      },
    ],
    ver_tabla: [
      {
        n: 'tabla',
        t: 'texto',
        r: true,
      },
    ],
    datos_tabla: [
      {
        n: 'tabla',
        t: 'texto',
        r: true,
      },
      {
        n: 'filtros',
        t: 'json',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
  },
  catastro: {
    ver_inmueble: [
      {
        n: 'referencia',
        t: 'texto',
        r: true,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    buscar_direccion: [
      {
        n: 'provincia',
        t: 'texto',
        r: true,
      },
      {
        n: 'municipio',
        t: 'texto',
        r: true,
      },
      {
        n: 'via',
        t: 'texto',
        r: true,
      },
      {
        n: 'numero',
        t: 'entero',
        r: true,
      },
      {
        n: 'bloque',
        t: 'texto',
        r: false,
      },
      {
        n: 'escalera',
        t: 'texto',
        r: false,
      },
      {
        n: 'planta',
        t: 'texto',
        r: false,
      },
      {
        n: 'puerta',
        t: 'texto',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    buscar_coordenadas: [
      {
        n: 'latitud',
        t: 'numero',
        r: true,
      },
      {
        n: 'longitud',
        t: 'numero',
        r: true,
      },
    ],
  },
  municipios: {
    buscar_municipio: [
      {
        n: 'nombre',
        t: 'texto',
        r: true,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: false,
      },
    ],
    ver_municipio: [
      {
        n: 'ine',
        t: 'texto',
        r: true,
      },
      {
        n: 'secciones',
        t: 'texto',
        r: false,
      },
    ],
    clasificacion: [
      {
        n: 'zona',
        t: 'texto',
        r: false,
      },
      {
        n: 'orden',
        t: 'enum',
        r: false,
        v: ['peor', 'mejor'],
      },
      {
        n: 'minimo_habitantes',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
  },
  carburantes: {
    buscar_municipio: [
      {
        n: 'nombre',
        t: 'texto',
        r: true,
      },
    ],
    gasolineras_baratas: [
      {
        n: 'municipio',
        t: 'texto',
        r: false,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: false,
      },
      {
        n: 'carburante',
        t: 'enum',
        r: true,
        v: [
          'gasolina95',
          'gasolina95_e10',
          'gasolina98',
          'diesel',
          'diesel_premium',
          'glp',
          'gnc',
          'adblue',
        ],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
  },
  'red-electrica': {
    precio_luz: [
      {
        n: 'fecha',
        t: 'fecha',
        r: false,
      },
      {
        n: 'sistema',
        t: 'enum',
        r: false,
        v: ['peninsular', 'canarias', 'baleares', 'ceuta', 'melilla'],
      },
    ],
    precio_luz_periodo: [
      {
        n: 'desde',
        t: 'fecha',
        r: true,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: true,
      },
      {
        n: 'agrupacion',
        t: 'enum',
        r: false,
        v: ['dia', 'mes'],
      },
    ],
    generacion: [
      {
        n: 'desde',
        t: 'fecha',
        r: true,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'agrupacion',
        t: 'enum',
        r: false,
        v: ['dia', 'mes'],
      },
      {
        n: 'sistema',
        t: 'enum',
        r: false,
        v: ['nacional', 'peninsular', 'canarias', 'baleares', 'ceuta', 'melilla'],
      },
    ],
  },
  alsa: {
    find_stops: [
      {
        n: 'query',
        t: 'texto',
        r: true,
      },
      {
        n: 'limit',
        t: 'entero',
        r: false,
      },
    ],
    search_buses: [
      {
        n: 'origin',
        t: 'texto',
        r: true,
      },
      {
        n: 'destination',
        t: 'texto',
        r: true,
      },
      {
        n: 'date',
        t: 'texto',
        r: false,
      },
      {
        n: 'return_date',
        t: 'texto',
        r: false,
      },
      {
        n: 'open_return',
        t: 'bool',
        r: false,
      },
      {
        n: 'adults',
        t: 'entero',
        r: false,
      },
      {
        n: 'young',
        t: 'entero',
        r: false,
      },
      {
        n: 'seniors',
        t: 'entero',
        r: false,
      },
      {
        n: 'children',
        t: 'entero',
        r: false,
      },
      {
        n: 'babies',
        t: 'entero',
        r: false,
      },
      {
        n: 'after',
        t: 'texto',
        r: false,
      },
      {
        n: 'before',
        t: 'texto',
        r: false,
      },
      {
        n: 'arrive_by',
        t: 'texto',
        r: false,
      },
      {
        n: 'service',
        t: 'texto',
        r: false,
      },
      {
        n: 'available_only',
        t: 'bool',
        r: false,
      },
      {
        n: 'direct_only',
        t: 'bool',
        r: false,
      },
      {
        n: 'include_packages',
        t: 'bool',
        r: false,
      },
      {
        n: 'limit',
        t: 'entero',
        r: false,
      },
    ],
  },
  contratacion: {
    buscar_licitaciones: [
      {
        n: 'texto',
        t: 'texto',
        r: false,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: false,
      },
      {
        n: 'cpv',
        t: 'texto',
        r: false,
      },
      {
        n: 'estado',
        t: 'enum',
        r: false,
        v: [
          'anuncio_previo',
          'en_plazo',
          'pendiente_de_adjudicacion',
          'adjudicada',
          'resuelta',
          'anulada',
        ],
      },
      {
        n: 'fuente',
        t: 'enum',
        r: false,
        v: ['ambas', 'placsp', 'agregadas'],
      },
      {
        n: 'paginas',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    ver_licitacion: [
      {
        n: 'id',
        t: 'texto',
        r: true,
      },
      {
        n: 'fuente',
        t: 'enum',
        r: true,
        v: ['placsp', 'agregadas'],
      },
      {
        n: 'paginas',
        t: 'entero',
        r: false,
      },
    ],
  },
  subvenciones: {
    buscar_convocatorias: [
      {
        n: 'texto',
        t: 'texto',
        r: false,
      },
      {
        n: 'desde',
        t: 'fecha',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'administracion',
        t: 'enum',
        r: false,
        v: ['estado', 'autonomica', 'local', 'otros'],
      },
      {
        n: 'organo',
        t: 'texto',
        r: false,
      },
      {
        n: 'region',
        t: 'texto',
        r: false,
      },
      {
        n: 'beneficiario',
        t: 'enum',
        r: false,
        v: [
          'personas_fisicas',
          'entidades_sin_actividad_economica',
          'pymes_y_autonomos',
          'gran_empresa',
        ],
      },
      {
        n: 'finalidad',
        t: 'texto',
        r: false,
      },
      {
        n: 'abiertas',
        t: 'bool',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
    ],
    ver_convocatoria: [
      {
        n: 'numero',
        t: 'texto',
        r: true,
      },
    ],
    buscar_concesiones: [
      {
        n: 'convocatoria',
        t: 'texto',
        r: false,
      },
      {
        n: 'nif',
        t: 'texto',
        r: false,
      },
      {
        n: 'desde',
        t: 'fecha',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
    ],
  },
  trafico: {
    buscar_incidencias: [
      {
        n: 'carretera',
        t: 'texto',
        r: false,
      },
      {
        n: 'pk_desde',
        t: 'numero',
        r: false,
      },
      {
        n: 'pk_hasta',
        t: 'numero',
        r: false,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: false,
      },
      {
        n: 'tipo',
        t: 'json',
        r: false,
      },
      {
        n: 'sentido',
        t: 'enum',
        r: false,
        v: ['positivo', 'negativo'],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    incidencias_cerca: [
      {
        n: 'lat',
        t: 'numero',
        r: true,
      },
      {
        n: 'lon',
        t: 'numero',
        r: true,
      },
      {
        n: 'radio_km',
        t: 'numero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
  },
  idescat: {
    buscar_tabla: [
      {
        n: 'q',
        t: 'texto',
        r: true,
      },
    ],
    ver_tabla: [
      {
        n: 'nodo',
        t: 'texto',
        r: true,
      },
    ],
    datos_tabla: [
      {
        n: 'tabla',
        t: 'texto',
        r: true,
      },
      {
        n: 'division',
        t: 'texto',
        r: true,
      },
      {
        n: 'lugar',
        t: 'texto',
        r: false,
      },
      {
        n: 'filtros',
        t: 'json',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
  },
  borme: {
    sumario_borme: [
      {
        n: 'fecha',
        t: 'fecha',
        r: true,
      },
    ],
    actos_provincia: [
      {
        n: 'fecha',
        t: 'fecha',
        r: true,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: true,
      },
      {
        n: 'empresa',
        t: 'texto',
        r: false,
      },
      {
        n: 'acto',
        t: 'texto',
        r: false,
      },
      {
        n: 'pagina',
        t: 'entero',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    buscar_empresa: [
      {
        n: 'nombre',
        t: 'texto',
        r: true,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: true,
      },
      {
        n: 'dias',
        t: 'entero',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
    ],
  },
  presupuestos: {
    resumen_presupuesto: [
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
    ],
    buscar_programa: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'politica',
        t: 'texto',
        r: false,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
    ],
    ver_programa: [
      {
        n: 'programa',
        t: 'texto',
        r: true,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
    ],
    ver_seccion: [
      {
        n: 'seccion',
        t: 'texto',
        r: true,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
    ],
    buscar_partidas: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'seccion',
        t: 'texto',
        r: false,
      },
      {
        n: 'organo',
        t: 'texto',
        r: false,
      },
      {
        n: 'programa',
        t: 'texto',
        r: false,
      },
      {
        n: 'economica',
        t: 'texto',
        r: false,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    inversiones: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'territorio',
        t: 'texto',
        r: false,
      },
      {
        n: 'seccion',
        t: 'texto',
        r: false,
      },
      {
        n: 'organo',
        t: 'texto',
        r: false,
      },
      {
        n: 'programa',
        t: 'texto',
        r: false,
      },
      {
        n: 'economica',
        t: 'texto',
        r: false,
      },
      {
        n: 'solo_administracion',
        t: 'bool',
        r: false,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    ingresos: [
      {
        n: 'entidad',
        t: 'texto',
        r: false,
      },
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
    personal: [
      {
        n: 'organo',
        t: 'texto',
        r: false,
      },
      {
        n: 'seccion',
        t: 'texto',
        r: false,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
    ],
    ejecucion: [
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
      {
        n: 'seccion',
        t: 'texto',
        r: false,
      },
      {
        n: 'organo',
        t: 'texto',
        r: false,
      },
      {
        n: 'programa',
        t: 'texto',
        r: false,
      },
      {
        n: 'economica',
        t: 'texto',
        r: false,
      },
      {
        n: 'anio',
        t: 'enum',
        r: false,
        v: ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
  },
  serpavi: {
    buscar_municipio: [
      {
        n: 'nombre',
        t: 'texto',
        r: true,
      },
      {
        n: 'provincia',
        t: 'texto',
        r: false,
      },
    ],
    alquiler_municipio: [
      {
        n: 'codigo',
        t: 'texto',
        r: true,
      },
      {
        n: 'anio',
        t: 'entero',
        r: false,
      },
      {
        n: 'tipo_vivienda',
        t: 'enum',
        r: false,
        v: ['colectiva', 'unifamiliar'],
      },
    ],
    comparar_municipios: [
      {
        n: 'codigos',
        t: 'texto',
        r: true,
      },
      {
        n: 'anio',
        t: 'entero',
        r: false,
      },
      {
        n: 'tipo_vivienda',
        t: 'enum',
        r: false,
        v: ['colectiva', 'unifamiliar'],
      },
    ],
    ranking_provincia: [
      {
        n: 'provincia',
        t: 'texto',
        r: true,
      },
      {
        n: 'anio',
        t: 'entero',
        r: false,
      },
      {
        n: 'tipo_vivienda',
        t: 'enum',
        r: false,
        v: ['colectiva', 'unifamiliar'],
      },
      {
        n: 'orden',
        t: 'enum',
        r: false,
        v: ['renta', 'eur_m2'],
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
  },
  cnmv: {
    buscar_notificaciones_insiders: [
      {
        n: 'emisor',
        t: 'texto',
        r: false,
      },
      {
        n: 'vigencia',
        t: 'enum',
        r: false,
        v: ['vigentes', 'sustituidas', 'todas'],
      },
      {
        n: 'desde',
        t: 'fecha',
        r: false,
      },
      {
        n: 'hasta',
        t: 'fecha',
        r: false,
      },
      {
        n: 'cursor',
        t: 'texto',
        r: false,
      },
    ],
    ver_notificacion_insiders: [
      {
        n: 'registro',
        t: 'texto',
        r: true,
      },
      {
        n: 'cursor',
        t: 'texto',
        r: false,
      },
    ],
  },
  eurostat: {
    buscar_conjunto: [
      {
        n: 'q',
        t: 'texto',
        r: true,
      },
    ],
    ver_dimensiones: [
      {
        n: 'conjunto',
        t: 'texto',
        r: true,
      },
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
    ],
    datos: [
      {
        n: 'conjunto',
        t: 'texto',
        r: true,
      },
      {
        n: 'geo',
        t: 'json',
        r: false,
      },
      {
        n: 'filtros',
        t: 'json',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
  },
  bce: {
    euribor: [
      {
        n: 'plazos',
        t: 'json',
        r: false,
      },
      {
        n: 'desde',
        t: 'texto',
        r: false,
      },
      {
        n: 'hasta',
        t: 'texto',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
    tipos_bce: [
      {
        n: 'desde',
        t: 'texto',
        r: false,
      },
      {
        n: 'hasta',
        t: 'texto',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
    bono_10_anos: [
      {
        n: 'paises',
        t: 'json',
        r: false,
      },
      {
        n: 'desde',
        t: 'texto',
        r: false,
      },
      {
        n: 'hasta',
        t: 'texto',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
    prima_de_riesgo: [
      {
        n: 'desde',
        t: 'texto',
        r: false,
      },
      {
        n: 'hasta',
        t: 'texto',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
    serie: [
      {
        n: 'conjunto',
        t: 'texto',
        r: true,
      },
      {
        n: 'clave',
        t: 'texto',
        r: true,
      },
      {
        n: 'desde',
        t: 'texto',
        r: false,
      },
      {
        n: 'hasta',
        t: 'texto',
        r: false,
      },
      {
        n: 'ultimos',
        t: 'entero',
        r: false,
      },
    ],
  },
  'banco-espana': {
    buscar_cuadro: [
      {
        n: 'q',
        t: 'texto',
        r: true,
      },
    ],
    ver_cuadro: [
      {
        n: 'cuadro',
        t: 'texto',
        r: true,
      },
      {
        n: 'q',
        t: 'texto',
        r: false,
      },
    ],
    datos_serie: [
      {
        n: 'cuadro',
        t: 'texto',
        r: true,
      },
      {
        n: 'serie',
        t: 'texto',
        r: true,
      },
      {
        n: 'desde',
        t: 'texto',
        r: false,
      },
      {
        n: 'hasta',
        t: 'texto',
        r: false,
      },
      {
        n: 'limite',
        t: 'entero',
        r: false,
      },
    ],
  },
};
