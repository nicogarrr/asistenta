# Índice de la documentación

[Rendimiento y fiabilidad del agente personal](benchmark-agente.md)

Guías de Asistenta en `docs/`, agrupadas por tema. Los títulos son los de cada
fichero. Las guías de usuario están en español; las notas `-qa` son notas de
verificación (qué se comprobó, cómo y con qué límites), no guías de uso.

Para empezar: el [README](../README.md) (inglés) y [README.es.md](../README.es.md)
(español). La [superficie de producto y la primera configuración](producto.md)
resume qué es esencial, qué es complemento y qué sigue experimental. El
[ROADMAP](../ROADMAP.md) recoge las decisiones tomadas, las recomendaciones del
equipo y lo descartado.

## Uso diario

- [Resumen de la mañana](resumen-diario.md)
- [Recordatorios](recordatorios.md)
- [Tus metas con avance y botones](metas.md)
- [Compromisos rastreados y proactividad programada](compromisos.md)
- [Rutinas de comando (sin modelo, coste 0)](rutinas-comando.md)
- [Entrega de rutinas programadas](rutinas-entrega.md)
- [Disparador «evento» (calendario)](disparador-evento.md)
- [La bandeja de entrada](bandeja.md)
- [Carpetas de proyecto (`/proyecto`)](proyecto.md)
- [Atajos del iPhone: «Oye Siri, pregunta a Asistenta»](atajos-iphone.md)
- [Dictado por voz en cualquier app](dictado.md)
- [Voz local (sherpa-onnx) y Piper](voz-piper.md)
- [Oído pequeño (TinyASR) para las notas de voz](voz-tinyasr.md)
- [Motor de palabra de activación openWakeWord (oww)](wakeword-oww.md)
- [Audio de Telegram por los altavoces del PC o la tele](audio-altavoz.md)
- [Brecha 3: barge-in fiable y verificación de hablante](voice-barge-speaker.md)
- [OCR de PDF y fotos por Telegram](ocr-telegram.md)
- [PDF a texto: tablas comprobadas](pdf-texto.md)
- [Vigilar precios desde el chat](vigilar-precio.md)
- [Pedido semanal de Mercadona](MERCADONA.md)
- [`/consumo`: tokens y coste estimado](consumo.md)
- [Copias de seguridad](copias-de-seguridad.md)
- [Privacidad local, control de datos y accesibilidad](privacidad-y-accesibilidad.md)
- [`/reintentar` y `/compactar`](reintentar-compactar.md)
- [Filtro de relevancia de eventos (fase 1)](attention-events.md)
- [Canal de entrada de alertas (CavaAI -> Asistenta)](alerts-inbox.md)
- [Cliente de lectura de GerarAI](gerarai-cliente.md) — conector opcional
  (como Gmail/Calendar, fuera del núcleo): tesis, cartera y alertas tras
  flag en los dos lados; sin GerarAI, Asistenta funciona igual.
- [GerarAI: prueba en vivo en tu PC](gerarai-prueba-en-vivo.md) — encender
  el conector y probarlo paso a paso, con la tabla de fallos.
- [Cierre mensual de gastos](cierre-mensual.md)
- [Prepara el viaje (`/viaje`)](prepara-viaje.md)
- [Despertares por reloj y propuesta de espaciar el latido](despertares.md)

## Correo

Ver [«Solapes conocidos»](#solapes-conocidos) más abajo: son cuatro guías
distintas sobre el correo, no una repetida.

- [Correo desde el chat](correo.md) — leer y enviar Gmail desde Telegram.
- [Correo como canal (F10)](correo-canal.md) — escribir a Asistenta por correo.
- [Correo por IMAP IDLE (fase 2)](mail-idle.md) — aviso de correo nuevo por IMAP.
- [Correo bajo petición con revisión (fase 4)](mail-reply.md) — responder desde
  tarjetas del bot, con revisión antes de enviar.
- [Superficies a €0: correo propio y WhatsApp (evaluación)](surfaces-email-whatsapp.md)

## Memoria, aprendizaje y skills

Ver [«Solapes conocidos»](#solapes-conocidos) más abajo.

- [Memoria de Asistenta](memoria.md) — qué recuerda y dónde vive.
- [Perfil vivo](perfil-vivo.md) — consentimiento por categoría, procedencia, relaciones declaradas y preferencias aplicadas con prueba.
- [Brecha 2: memoria semántica, mejora de skills en uso y modelo de usuario](brecha2-memoria-aprendizaje.md)
- [Skills de Matt Pocock adaptadas a Asistenta](skills-matt.md)
- [Skills incluidas: diagnosticar bugs y TDD](skills-incluidas.md)
- [Buscar skills (`/skills buscar`)](skills-buscar.md)
- [Investigación amplia en paralelo (`/investiga amplio`)](investiga-amplio.md)
- [Auditoría de context engineering (27-oct-2026)](context-engineering-audit.md)
- [PERSONALIDAD.md y memoria curada](personalidad-y-memoria-curada.md)

## Ahorro

- [Ahorro: suscripciones y reembolsos desde el correo](ahorro.md) —
  conectado al daemon, apagado salvo `PA_AHORRO_ESCANEO=1`; solo lectura,
  propone y nunca cancela por su cuenta.

## REA: mirar apps por dentro

- [REA: mirar cómo funciona una app por dentro](rea.md) — uso, con `PA_REA`.
- [REA para el equipo: estudiar cómo hacen las cosas otras apps](rea-equipo.md)

## Tele

- [Tele LG: órdenes, estado, encendido por red y modo cine](tv-ordenes.md)
- [Conéctate a la TV: primera vez](tv-conectar.md)
- [Inspección LG webOS sin cambios](tv-inspection.md)
- [TV vision (piccap + magic_mapper) - plan de ejecución](tv-vision-setup.md)

## Windows y el PC

- [Asistenta como app de Windows](app-windows.md)
- [Arranque completo de Windows](windows-startup.md)
- [Parar todo en el PC / Levantar todo (desde Telegram)](pausa-pc.md)
- [Captura y coordenadas Windows con escalado DPI](windows-screen-dpi-qa.md)
- [Parada local Windows con DACL](windows-stop-dacl-qa.md)

## Panel y acceso remoto

- [Panel desde el móvil, sin abrir puertos (F14)](panel-remoto.md)
- [Panel editable: qué se puede hacer y qué no (F1)](panel-editable-qa.md)
- [Asistenta en el móvil como app (PWA) y avatar](pwa-movil.md)
- [Móvil nativo y camino a tiendas: Capacitor sí, TWA no (todavía)](movil-nativo-tiendas.md)
- [`pa status`: cómo está Asistenta, sin tocar nada](status-cli-qa.md)

## MCP e integraciones

- [Asistenta como servidor MCP (solo lectura)](mcp-servidor.md)
- [MCP por HTTP (Streamable HTTP)](mcp-http.md)
- [MCP de empleo tech en España](mcp-empleo.md)
- [Conectar tu Google Calendar](google.md)
- [Conectores OAuth de solo lectura (Gmail, Calendar, Drive) y mensajería](conectores-oauth.md)
- [Conectores reales tras flag PA_CONECTORES_REALES](conectores-reales.md)
- [Tintero: inferencia local en GPU tras flag PA_TINTERO](tintero-local.md)
- [Conectores vivos en 1 paso: Google y Telegram (lista exacta para ti)](conectores-1-paso.md)
- [Integraciones: lo que tienes que hacer tú (Windows)](SETUP-INTEGRACIONES.md)
- [Webhook local (`PA_WEBHOOK_PORT`)](webhook.md)
- [Sandbox opcional para la herramienta shell (F12)](shell-sandbox.md)
- [Ver y tocar el iPhone desde Asistenta (WebDriverAgent, experimental)](iphone-wda.md)
- [iPhone: control total activado (gratis)](iphone-control-total.md)
- [Skydive en el iPhone, probado en asistenta](iphone-skydive.md)
- [Control de Android y iPhone desde Asistenta](iphone-stardive.md)
- [Orbit: interfaz espacial tipo Jarvis](orbit.md)
- [Mensajería multicanal](mensajeria.md)
- [Roadmap estilo OpenClaw: PR4–PR10](openclaw-roadmap.md)
- [Nodos y pairing](openclaw-nodos-pairing.md)
- [Canales, plugins y SKILL.md estilo OpenClaw](openclaw-canales-plugins.md)
- [Onboarding, doctor y auditoría de seguridad](openclaw-onboarding.md)
- [Canvas/A2UI y multiagente estilo OpenClaw](openclaw-canvas-multiagente.md)
- [Control UI en /app](app-ui.md)
- [Navegador: descargas, subidas y dominios aprobados](navegador-ficheros.md)

## Fiabilidad y primeros pasos

- [Seguridad y primer uso](seguridad-onboarding.md)
- [Onboarding personal, feedback y evals personales](personal-onboarding-feedback-evals.md)
- [Móvil: PWA, voz, avatar y primer uso](movil-pwa-voz.md)
- [Memoria entre superficies, objetivos y compromisos](memoria-objetivos-compromisos.md)
- [Dispositivos emparejados, recuperación y nota de evals](dispositivos-y-recuperacion.md)
- [Multiusuario: roles, scopes y dispositivos por persona](multiusuario-roles.md)
- [OpenClaw: integración sobre el core](openclaw-integracion.md)
- [Protocolo de llamada de voz en vivo (v1)](voz-live-protocolo.md)
- [Loop continuo tipo Skydive (Windows)](loop-skydive.md)
- [Sesión multimodal única (loop + voz + móvil)](multimodal-loop.md)
- [Memoria: vigencia, atribución y coste de lectura](memoria-vigencia.md)
- [Túnel de viento local de Asistenta](tunel-viento.md)
- [Packaging firmado y tiendas: preparado, bloqueado en cuentas](packaging-firmado-tiendas.md)

- [Onboarding, dispositivos y salud](fiabilidad.md) —
  `pa fiabilidad`: guía de primeros pasos, emparejamiento de dispositivos
  tras flag (registro único) y healthchecks con política de
  autorrecuperación; nota benchmark reproducible de evals. El feed vive en
  proactividad (`/feed`).

## Auto-mejora, evals y decisiones

- [Mensajería multicanal](mensajeria.md)
- [Seguridad y primer uso](seguridad-onboarding.md)
- [Conectores reales](conectores-reales.md)
- [Dispositivos y recuperación](dispositivos-y-recuperacion.md)
- [Móvil, PWA y voz](movil-pwa-voz.md)
- [Puerta local de tests/CI](puerta-local.md) — `npm run puerta`: espejo de
  la CI en local, la verdad antes de fusionar.
- [Auto-mejora: el examen de la batería](evolve-bateria.md)
- [Puerta de contenido externo (taint)](taint-gate.md)
- [Servicios adoptados ("modo Gertru")](servicios.md)
- [Decisión: módulos sin cablear](decision-unwired.md) — qué hacer con los 19
  módulos de `test/orphan-modules.test.ts` que el daemon no usa.
- [Enrutador web propio (search + fetch, gratis, con medición)](web-router.md)
- [Benchmark enrutador web — 2026-10-17 (real, no simulado)](web-router-bench.md)
- [Equipo de build (EXPLORER → PLANNER → IMPLEMENTER)](equipo-build.md)
- [Ciclo semanal de calidad](calidad-semanal.md)
- [Repos evaluados — diciembre de 2026](REPOS_EVALUADOS_2026-12.md)

## Notas de verificación (QA)

Notas de qué se comprobó y con qué límites. No son guías de uso.

- [Setup local parcial](setup-qa.md)
- [Propiedad sin reclamación para el futuro wizard](setup-ownership-qa.md)
- [Arranque y error antes del primer hilo](startup-preflight-qa.md)
- [Diagnóstico local desde la consola](diagnose-cli-qa.md)
- [Daemon real por el canal de QA (humo de punta a punta)](qa-daemon-e2e.md)
- [Control local: primitiva Linux, no integración de producto todavía](daemon-control-qa.md)
- [Parada local autenticada en Linux](daemon-stop-qa.md)
- [Ayuda y menú de Telegram en español](telegram-help-qa.md)
- [Motivos de aprobación en español](approval-reasons-es-qa.md)
- [Entrada secreta por pipe](vault-stdin-qa.md)
- [Exclusión de escritores portable en Linux](vault-writer-lock-qa.md)
- [Aislamiento de credenciales](aislamiento-credenciales.md)
- [Ping del watcher de autoactualización](wake-2026-11-19.md)

## Subcarpetas

- [`qa/` (Hy4)](qa/hy4-selector.md) — evidencia visual del selector Hy4
  ([imagen](qa/hy4-selector.png)).
- [`quality/` (Hy4)](quality/hy4-go-selector.md) — Hy4 Flash por Go: selección
  explícita, sin activación de producción.
- [`img/`](img/) — capturas que usa el README (panel, bandeja, Telegram).

## Solapes conocidos

No se fusionan los ficheros: cada uno cubre un ángulo distinto y fusionarlos
perdería esa distinción. Si algún día se fusionan, que sea una decisión
explícita, no una limpieza silenciosa.

### Correo: cuatro guías

- [correo.md](correo.md) — **uso desde el chat**: leer y enviar Gmail con las
  herramientas `correo` / `correo_reglas` desde Telegram.
- [correo-canal.md](correo-canal.md) — **el correo como canal de entrada**
  (F10, apagado por defecto): escribir a Asistenta por correo y que conteste
  en el mismo hilo.
- [mail-idle.md](mail-idle.md) — **aviso en tiempo real** (fase 2, IMAP IDLE):
  enterarse de que llegó correo nuevo sin sondear.
- [mail-reply.md](mail-reply.md) — **responder bajo petición** (fase 4):
  responder desde tarjetas del bot, con revisión antes de enviar.

### Memoria: guía de usuario y brecha de mejora

- [memoria.md](memoria.md) — **qué recuerda Asistenta y dónde vive** (ficheros
  en tu PC: índice, perfil, episodios, procedimientos).
- [brecha2-memoria-aprendizaje.md](brecha2-memoria-aprendizaje.md) — **cierre
  de la brecha de memoria/aprendizaje** frente a otros asistentes: memoria
  semántica de 3 niveles, mejora de skills en uso y modelo de usuario.
