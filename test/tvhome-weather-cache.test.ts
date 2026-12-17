import { describe, expect, it, vi } from 'vitest';
import {
  cachedForecastFor,
  FORECAST_CACHE_KEY,
  FORECAST_FRESH_MS,
  FORECAST_SHOWN_MS,
  type Forecast,
  fetchForecast,
  forecastCacheKey,
  forecastRetryDelayMs,
  readForecastCache,
  writeForecastCache,
} from '../tools/tv-home/src/service/weather.js';

function fakeStorage(): {
  store: Map<string, string>;
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
} {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
}

const GIJON = { latitude: 43.5322, longitude: -5.6611, temperatureUnit: 'celsius' as const };
const NOW = 1_800_000_000_000;

const FC: Forecast = {
  now: { temp: 18, unit: '°C', label: 'Despejado', glyph: '☀' },
  hours: [{ hour: 12, temp: 19, glyph: '☀' }],
  days: [{ label: 'Hoy', hi: 21, lo: 12, glyph: '☀' }],
  isDay: true,
  sunrise: '2027-01-14T08:54',
  sunset: '2027-01-14T18:12',
};

describe('tv-home weather cache (patrón Hearth)', () => {
  it('escribe y lee una previsión fresca para la misma ubicación', () => {
    const s = fakeStorage();
    writeForecastCache(s, forecastCacheKey(GIJON), FC, NOW);
    expect(cachedForecastFor(s, GIJON, NOW + FORECAST_FRESH_MS - 1)).toEqual(FC);
  });

  it('la copia se puede seguir mostrando pasado el intervalo de refresco, hasta 6 h', () => {
    const s = fakeStorage();
    writeForecastCache(s, forecastCacheKey(GIJON), FC, NOW);
    expect(cachedForecastFor(s, GIJON, NOW + FORECAST_FRESH_MS + 60_000)).toEqual(FC);
    expect(cachedForecastFor(s, GIJON, NOW + FORECAST_SHOWN_MS - 1)).toEqual(FC);
  });

  it('una lectura más vieja que SHOWN ya no se muestra', () => {
    const s = fakeStorage();
    writeForecastCache(s, forecastCacheKey(GIJON), FC, NOW);
    expect(readForecastCache(s, NOW + FORECAST_SHOWN_MS + 1)).toBeNull();
  });

  it('JSON corrupto o forma incompleta → null', () => {
    const s = fakeStorage();
    s.setItem(FORECAST_CACHE_KEY, '{not json');
    expect(readForecastCache(s, NOW)).toBeNull();
    s.setItem(
      FORECAST_CACHE_KEY,
      JSON.stringify({ at: NOW, key: 'k', forecast: { now: { temp: 1 } } }),
    );
    expect(readForecastCache(s, NOW)).toBeNull();
    s.setItem(FORECAST_CACHE_KEY, JSON.stringify({ key: 'k', forecast: FC })); // sin at
    expect(readForecastCache(s, NOW)).toBeNull();
  });

  it('cambiar de unidad o de ciudad invalida la copia (no muestra °C de otra ciudad)', () => {
    const s = fakeStorage();
    writeForecastCache(s, forecastCacheKey(GIJON), FC, NOW);
    expect(cachedForecastFor(s, { ...GIJON, temperatureUnit: 'fahrenheit' }, NOW)).toBeNull();
    expect(
      cachedForecastFor(s, { ...GIJON, latitude: 40.4168, longitude: -3.7038 }, NOW),
    ).toBeNull();
  });

  it('la clave redondea coordenadas a ~100 m (ruido GPS irrelevante)', () => {
    expect(forecastCacheKey(GIJON)).toBe(forecastCacheKey({ ...GIJON, latitude: 43.53221 }));
    expect(forecastCacheKey(GIJON)).not.toBe(forecastCacheKey({ ...GIJON, latitude: 43.54 }));
  });

  it('storage que falla al escribir no rompe el fetch (cacheo best-effort)', () => {
    const boom = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => writeForecastCache(boom, 'k', FC, NOW)).not.toThrow();
  });
});

describe('forecastRetryDelayMs (backoff Hearth 2→10→30)', () => {
  it('escala 2, 10 y se queda en 30 min', () => {
    expect(forecastRetryDelayMs(1)).toBe(2 * 60_000);
    expect(forecastRetryDelayMs(2)).toBe(10 * 60_000);
    expect(forecastRetryDelayMs(3)).toBe(30 * 60_000);
    expect(forecastRetryDelayMs(10)).toBe(30 * 60_000);
  });
});

describe('TTL durante una sesión abierta', () => {
  it('la misma lectura sirve toda la sesión hasta 6 h, en varios puntos', () => {
    const s = fakeStorage();
    writeForecastCache(s, forecastCacheKey(GIJON), FC, NOW);
    for (const t of [
      0,
      60_000,
      FORECAST_FRESH_MS,
      60 * 60_000,
      5 * 60 * 60_000,
      FORECAST_SHOWN_MS - 1,
    ]) {
      expect(cachedForecastFor(s, GIJON, NOW + t)).toEqual(FC);
    }
    expect(cachedForecastFor(s, GIJON, NOW + FORECAST_SHOWN_MS + 1)).toBeNull();
  });
});

import {
  forecastCacheKey as _key,
  staleLabel as _staleLabel,
  writeForecastCache as _write,
  cachedReadingFor,
} from '../tools/tv-home/src/service/weather.js';

describe('antiguedad visible', () => {
  it('no marca lecturas recientes y marca las viejas', () => {
    const now = 10 * 3_600_000;
    expect(_staleLabel(now - 20 * 60_000, now)).toBeNull();
    expect(_staleLabel(now - 31 * 60_000, now)).toBe('hace 31 min');
    expect(_staleLabel(now - 3 * 3_600_000 - 5, now)).toBe('hace 3 h');
  });
  it('cachedReadingFor devuelve at, respeta ubicacion y caducidad 6h', () => {
    const store = new Map<string, string>();
    const s = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const loc = { latitude: 40.4168, longitude: -3.7038, temperatureUnit: 'celsius' };
    const fc = {
      now: { temp: 20, glyph: 'x', label: 'l', unit: '°C' },
      hours: [],
      days: [],
    } as never;
    _write(s, _key(loc), fc, 1000);
    expect(cachedReadingFor(s, loc, 2000)?.at).toBe(1000);
    expect(cachedReadingFor(s, { ...loc, temperatureUnit: 'fahrenheit' }, 2000)).toBeNull();
    expect(cachedReadingFor(s, loc, 1000 + 6 * 3_600_000 + 1)).toBeNull();
  });
});

describe('muestras incompletas de la previsión', () => {
  it('descarta el futuro y las filas corruptas antes de volver a pintar', () => {
    const s = fakeStorage();
    const key = forecastCacheKey(GIJON);
    writeForecastCache(s, key, { ...FC, now: { ...FC.now, unit: '°F' } }, NOW);
    expect(readForecastCache(s, NOW)).toBeNull();
    writeForecastCache(s, key, FC, NOW + 1);
    expect(readForecastCache(s, NOW)).toBeNull();
    s.setItem(
      FORECAST_CACHE_KEY,
      JSON.stringify({ at: NOW, key, forecast: { ...FC, hours: [null] } }),
    );
    expect(readForecastCache(s, NOW)).toBeNull();
  });

  it('no convierte una temperatura nula en 0° ni la guarda como lectura válida', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ current: { temperature_2m: null } }));
    try {
      await expect(fetchForecast({ ...GIJON, name: 'Prueba' })).rejects.toThrow(
        'Temperatura no disponible',
      );
    } finally {
      fetch.mockRestore();
    }
  });

  it('mantiene 0° real y omite horas pasadas, huecos y días sin mínima', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        current: { temperature_2m: 0, weather_code: 3, time: '2026-03-01T14:00' },
        hourly: {
          time: ['2026-03-01T13:00', '2026-03-01T15:00', '2026-03-01T16:00'],
          temperature_2m: [15, null, -2],
        },
        daily: {
          time: ['2026-03-01', '2026-03-02'],
          temperature_2m_max: [0, 3],
          temperature_2m_min: [-4, null],
        },
      }),
    );
    try {
      const reading = await fetchForecast({ ...GIJON, name: 'Prueba' });
      expect(reading.now.temp).toBe(0);
      expect(reading.hours).toMatchObject([{ hour: 16, temp: -2 }]);
      expect(reading.days).toMatchObject([{ label: 'Hoy', hi: 0, lo: -4 }]);
    } finally {
      fetch.mockRestore();
    }
  });
});
