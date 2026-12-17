# Tintero: inferencia local en GPU (tras flag, apagado por defecto)

[Tintero](https://github.com/GodGMN/tintero) (MIT) es un servidor local de
inferencia para modelos abiertos —Qwen4-35B-A3B e Inkling-2-Mini— en GPU
NVIDIA (CUDA), AMD (HIP) o Apple Silicon (Metal), con API compatible con
OpenAI. Asistenta lo integra como un proveedor local más, igual que Ollama o
LM Studio, pero **apagado por defecto**: sin `PA_TINTERO=1` el preset y el
enrutado `tintero:modelo` fallan cerrado con un mensaje claro.

## Qué necesitas

- Una GPU compatible: 24 GB+ para el modelo residente, o tarjetas de 12 GB
  con los presets con caché de expertos de Tintero (consulta su README).
- Tintero instalado y sirviendo en tu máquina. Instalador guiado:
  `./install.sh` en Linux o `INSTALL-TINTERO.bat` en Windows, desde un clon
  de `GodGMN/tintero`. Por defecto publica la API en
  `http://127.0.0.1:8085/v1`.
- Opcional: `TINTERO_API_KEY` en el servidor si quieres exigir clave; la
  misma variable en Asistenta la envía. Sin ella, no hace falta clave.

## Encenderlo en Asistenta

Como proveedor principal:

```env
PA_TINTERO=1
PA_PROVIDER_PRESET=tintero
# PA_MODEL=qwen4            (por defecto; el nombre que sirva tu Tintero)
# PA_BASE_URL=http://127.0.0.1:8085/v1   (por defecto)
# TINTERO_API_KEY=…         (solo si tu servidor la exige)
# PA_CONTEXT_WINDOW=131072  (según preset/hardware; por defecto 65536)
```

O solo para lo rápido/utilidad, manteniendo tu proveedor principal:

```env
PA_TINTERO=1
PA_MODELO_RAPIDO=tintero:qwen4
PA_UTILITY_MODEL=tintero:qwen4
```

## Límites honestos

- Es inferencia en tu GPU: sin factura por token, pero la calidad y la
  velocidad dependen del modelo y la tarjeta. No sustituye por defecto al
  proveedor principal; encenderlo y elegir dónde se usa es decisión tuya.
- Asistenta nunca envía el parámetro `ablate` de Tintero: la abliteración
  en tiempo de ejecución queda fuera.
- Si Tintero no está levantado, las llamadas fallan como cualquier servidor
  local caído; el respaldo configurado (`PA_FALLBACK_MODEL(S)`) sigue
  aplicando.
