# Asistenta

<p align="center"><img src="docs/img/hero.jpg" alt="Asistenta: your personal assistant on your PC, via Telegram. Two chats: a reminder with buttons and an email waiting for your OK; opening YouTube on the TV, a photo from the PC camera, turning the volume down and the reminder list" width="100%" /></p>

<p align="center"><b>Your personal assistant on your own PC. You talk to it on Telegram and it gets things done: your computer, your TV, your email and your reminders.</b></p>

<p align="center">

[![CI](https://github.com/nicogarrr/asistenta/actions/workflows/ci.yml/badge.svg)](https://github.com/nicogarrr/asistenta/actions/workflows/ci.yml)
[![Windows](https://github.com/nicogarrr/asistenta/actions/workflows/windows.yml/badge.svg)](https://github.com/nicogarrr/asistenta/actions/workflows/windows.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 24+](https://img.shields.io/badge/Node-24%2B-339933?logo=node.js&logoColor=white)](package.json)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D4)](docs/app-windows.md)
[![Tests: vitest](https://img.shields.io/badge/tests-vitest-6E9F18?logo=vitest&logoColor=white)](#development-and-qa)

</p>

> Language: **English** | [Español](README.es.md)

> **Status:** work in progress. A feature existing in the code does not mean it is configured or validated on your machine. Messages sent to the LLM provider leave your PC to that provider. Preset names do not guarantee quota or zero cost.

- **Problem it solves:** having an assistant that actually does things (not just chat) while your data, keys and approvals stay on your own machine.
- **Who it is for:** people who want their own personal agent and are comfortable creating a Telegram bot and an LLM API key.
- **Cost:** everything is free except the LLM API key, billed by your provider per use.
- **Version:** `0.1.0` (`package.json`), Node 24 or newer, MIT license.

> **Current status (rechecked 13 Dec 2026) — read this first:** CI is still **not green**: recent merged pull requests still do not get a green check, and issue [#2478](https://github.com/nicogarrr/asistenta/issues/2478) (jobs failing in about 1–4 seconds without running any steps) is the known infrastructure failure behind it. The CI and Windows badges above are links, not a green signal, and the guards (env-example, orphan-modules, docs freshness and the rest) do not protect a pull request while CI is down — run them locally. A red badge therefore does not by itself mean the change is broken. See [FAQ](#faq-and-troubleshooting).

> The assistant speaks Spanish: the screenshots below show its real Spanish interface.

## What's new (16 Dec 2026)

- **Orbit, a Jarvis-style spatial interface (`pa orbit`).** Floating panels over your webcam: say "tasks, email, scores and music" and they open in parallel; pinch to click, sweep your hand to close everything. Free: your camera, MediaPipe hand tracking in your browser, image never leaves your PC. Music opens Spotify search; with `PA_ORBIT_CONECTORES=1` (or `--conectores`) tasks, email, calendar and Spotify are read in read-only mode, and without a connected account each panel says which step is missing. Guide (Spanish): [docs/orbit.md](docs/orbit.md).
- **Stardive inside Asistenta: phone control from Windows.** Android over ADB and iPhone through the iCTRL runner, behind `PA_MOVIL_PUENTE=1` with a local token, every tap approved by you, one run per device and final actions (send/pay/delete) never repeated by accident. Voice without another paid API: Hex/Gboard dictation or local Whisper. The bridge is in `deploy/stardive/`; the iOS runner is signed and installed separately, and a real-phone session is still pending physical validation. Guide (Spanish): [docs/iphone-stardive.md](docs/iphone-stardive.md).
- **Sharper memory and tools.** The agent bench went to 86/86 turn decisions and exact tool loading, with local recall and recovery that avoids repeating actions after a cut.

## A quick look

<p><img src="docs/img/panel.jpg" alt="Asistenta's local web panel with a pending email approval, the chat, goals and routines, with sample data" width="100%" /></p>

**Telegram to talk to it, the local panel to see everything.** Approvals, chat, goals, routines, tasks and parcels in one place, on your PC.

<table>
  <tr>
    <td width="33%"><img src="docs/img/telegram-estado.jpg" alt="Asistenta's answer to /estado on Telegram: version, tools, today's log and model" /></td>
    <td width="33%"><img src="docs/img/panel-semana.jpg" alt="Panel: this week's tasks and parcels on their way" /></td>
    <td width="33%"><img src="docs/img/bandeja.jpg" alt="Asistenta's icon next to the Windows clock in its three colours, and its menu" /></td>
  </tr>
  <tr>
    <td><b>/estado</b><br/>How Asistenta is doing, which tools are ready and which model it uses, without spending tokens.</td>
    <td><b>Your week</b><br/>Tasks with day and time, and the parcels you are waiting for, with their tracking number.</td>
    <td><b>Next to the clock</b><br/>Green: running and on Telegram. Amber: no Telegram. Red: stopped. No console windows.</td>
  </tr>
</table>

<sub>All sample data. The panel is the real panel (<code>src/webui</code>) served locally with sample data. The Telegram chats reproduce the exact texts the code produces (reminder, email approval, <code>/tv</code>, <code>/recordatorios</code> and <code>/estado</code>); the phone frame is a drawing and the camera photo is a generated sample picture. The tray icons are drawn with the same colours and menu as <code>scripts/windows-app/bandeja.ps1</code>. No real account or data.</sub>

## What makes it different

- **Orbit: talk and gesture, panels appear.** `pa orbit` puts floating panels over your webcam — voice order, pinch to click, hand sweep to close — free and local. See [What's new](#whats-new-16-dec-2026).
- **Your phone, from your PC.** Android (ADB) and iPhone (iCTRL/Stardive) control with your approval on every tap and no accidental double-sends. See [What's new](#whats-new-16-dec-2026).
- **It drives your PC for real.** It sees the screen and uses the mouse and keyboard: opens apps, clicks and types for you (Computer Use).
- **Your TV, from the chat.** It wakes your LG TV with Wake-on-LAN and handles apps, volume and channels. Simple orders with `/tv` run instantly, without spending model tokens.
- **Speaker mode.** `/altavoz pc` or `/altavoz tele`: every voice note you send plays as it arrives, on the PC or the TV.
- **The PC camera on demand.** "Take a photo with the PC camera" and it lands in the chat. Short video clips too.
- **Dictation in any app.** Hold the key, speak, let go: the text appears wherever your cursor is, transcribed on your own PC.
- **Local OCR.** It reads scanned PDFs and photos on your PC, with no cloud.
- **It learns from your corrections.** Say "no, I prefer…" and it keeps that as a rule for next time. At night it merges duplicate memories, with a backup first. See [Memory and learning](#memory-and-learning).
- **It grows new abilities.** Ask for a feature in plain words: it proposes it and builds it only after your "sí". When a multi-step task works out, it offers to save it as a skill.
- **Email with your OK.** You see the exact draft (to, subject, text) before it goes out. Mail rules in plain words ("LinkedIn to the bin") always show you the list before acting.
- **Parcels and your week at a glance.** It tracks deliveries from your email and shows tasks and parcels in the panel.
- **It respects your quiet hours.** "Don't text me before 9" also applies to its own check-ins. Optional morning briefing (`PA_BRIEFING=1`).
- **Natural reminders.** "Every two weeks", "Monday to Friday"… and they arrive with buttons to snooze.
- **Secrets never reach the model.** Keys live in a local vault on your PC.
- **It updates itself, safely.** If an update fails halfway, it goes back to the previous version on its own.
- **It watches your money, read-only.** The savings lane (`src/ahorro/*`) detects subscriptions and refunds from mail you already read. It is wired into the daemon but off unless you opt in (`PA_AHORRO_ESCANEO=1`): then it scans every 6 hours and proposes new subscriptions, never cancelling anything on its own. See [Savings (ahorro)](#savings-ahorro).
- **Personal by design, with your consent.** A consented onboarding interview and a living profile (preferences, routines, relationships, goals, style and quiet hours) shape every turn and the proactive-notice arbiter — budget, cooldown and silence included. You can inspect, correct, revoke or forget it; revoking leaves no orphan state. GerarAI is not part of the core: Asistenta is built to adapt to whoever uses it.
- **Lean on tokens, not on quality.** Deferred tool schemas and selective context cut a short chat turn from 3,670 to 1,095 tokens (−70 %; shell −67 %, write −68 %, computer −49 %) with identical evals before/after. Sensitive work never drops to a cheaper model to save tokens.
- **Connectors behind flags, fail-closed.** Gmail (read-only, metadata first), Calendar and Drive readers, Telegram/WhatsApp messaging and the mobile PWA/Capacitor surface are built and tested behind off-by-default flags. OAuth is fail-closed with refresh-token rotation; nothing activates, and no account is connected, until you connect it and switch it on.
- **It connects to GerarAI — optionally.** GerarAI is an optional connector like Gmail or Calendar, outside the core and the critical path: without it Asistenta works exactly the same, and a GerarAI failure never blocks startup or a turn. Link your private chat with `/link` for alerts; the read-only client (theses, portfolio, alerts) calls endpoints GerarAI exposes behind its own off-by-default flag, and until both sides are switched on it says so plainly instead of inventing data. See [Connections](#connections-calendar-github-and-gerarai).

## Where it stands (13 Dec 2026)

Asistenta is benchmarked round by round against Muse, Hermes Agent, Grok Bot and Instinct on one weighted rubric (15 dimensions: memory, proactivity, voice, messaging, browser/computer use, connectors, multi-agent, goals, mobile, approvals, reliability, security, extensibility, onboarding and fit). Only merged, verified work scores; the references were not re-measured in the latest round.

| Assistant | Score |
| --- | ---: |
| **Asistenta** | **0.813** |
| Muse | 0.803 |
| Hermes Agent | 0.782 |
| Grok Bot | 0.730 |
| Instinct | 0.635 |

Read that honestly: **+0.010 over Muse is a narrow lead, not a solid win.** It is a self-assessment, and much of what is new sits behind flags or has not yet been proven on a real PC and phone. The live gaps are connectors with real OAuth accounts, multi-agent depth (the largest gap closable in code), messaging and mobile. A 1.0 is not reachable with flagged code alone: it needs live accounts, a dedicated Telegram bot, and real-device validation. Architecture is being split out of the old monolithic `cli.ts` in verified phases, and most previously declared test failures were fixed in the 0.813 round.

## Contents

- [What makes it different](#what-makes-it-different) · [Where it stands](#where-it-stands-13-dec-2026)
- [What it is and how it works](#what-it-is-and-how-it-works)
- [Start here (Windows)](#start-here-windows-10-minutes) · [.exe installer](#exe-installer-recommended-when-the-release-publishes-it)
- [What you can do](#what-you-can-do)
- [Memory and learning](#memory-and-learning) · [Savings (ahorro)](#savings-ahorro) · [Connections](#connections-calendar-github-and-gerarai) · [Daily budget](#daily-budget)
- [What is free](#what-is-free)
- [Useful commands](#useful-commands)
- [Essential configuration](#essential-configuration-env)
- [Security and privacy](#security-and-privacy)
- [FAQ and troubleshooting](#faq-and-troubleshooting)
- [Uninstalling Asistenta](#uninstalling-asistenta)
- Manual install: [Prerequisites](#prerequisites) · [Preparing the code](#preparing-the-code) · [Configuration without secrets](#configuration-without-secrets) · [Secrets and Telegram](#secrets-and-telegram) · [Check and start](#check-and-start)
- [Local web panel](#local-web-panel) · [Autostart](#autostart) · [Local OCR](#local-ocr-optional) · [Voice dictation](#voice-dictation-anywhere-optional)
- [Development and QA](#development-and-qa) · [How it is organized](#how-it-is-organized) · [Glossary](#glossary) · [Contributing](#contributing) · [License and credits](#license-and-credits)

## What it is and how it works

Asistenta is an open-source personal assistant that lives on your Windows PC. You talk to it from your private Telegram bot (text or voice notes) and it acts: it uses your computer, your TV, your email, your reminders and your documents. It only obeys you, and anything sensitive (sending an email, opening a new website, actions outside the allow list) is asked first with buttons. It remembers context across conversations and proposes plans for multi-day goals that only run after your approval. The daemon runs on your machine; a local web panel shows chat, approvals, sessions, memory, status and audit, sharing the same permission flow as Telegram.

```text
You on Telegram  <-->  Asistenta daemon (your PC)  <-->  LLM provider (the only paid part)
                              |
                     local web panel (loopback + token):
                     chat, approvals, memory, status, audit
                              |
        tools: browser, Windows desktop, voice, OCR, mail,
        calendar, reminders, routines, goals, TV, iPhone
```

## Start here (Windows, 10 minutes)

In this guide `pa` means `node dist\cli.js`, run from the Asistenta folder.

1. Install Node 24 or newer, free, from https://nodejs.org.
2. Download Asistenta. Best with git, so it updates itself: `git clone https://github.com/nicogarrr/asistenta` (if Windows says "git is not recognized", install it free from https://git-scm.com and open a new window). "Code -> Download ZIP" also works (unzip before opening anything), but then it does not self-update: download the ZIP again for a new version. Put it outside OneDrive (e.g. `C:\Asistenta`): OneDrive locks files and the install fails.
3. In Telegram, talk to @BotFather, create your bot with `/newbot` and copy the token it gives you.
4. Get the model key from your provider's website (OpenCode by default). This is the only paid part.
5. With internet access, double-click `instalar.bat`. It checks Node and npm, downloads the pieces, installs, compiles and asks for the token and the key (they are not shown as you paste them). If you see "Windows protected your PC", stop there: do not click "Run anyway". Check the folder came from the official repository (github.com/nicogarrr/asistenta); if in doubt, do not use that copy and, if you need a fresh one, clone the official repository into another folder (the old one stays as it is). Only consider the `.exe` installer if the same official release publishes both the `.exe` and its `Asistenta-Instalador.sha256`, the hash matches and Windows does not warn or block again; if any is missing or Windows blocks it, do not install.
6. When asked, send "hola" to your bot and confirm on the PC that it is you. That way only you can talk to it. The same wizard asks your name and profile (Esencial by default, Avanzado optional), saves your timezone and, on Windows, enables desktop control.
7. The wizard installs Windows autostart and starts Asistenta by default; you can also open it by hand with `levantar.bat`. Opening the panel is `node dist\cli.js panel`.
8. Write to your bot or open the panel. Done.
9. Check what is essential, a complement or experimental with `node dist\cli.js producto` ([product guide](docs/producto.md)); start/update details are in [docs/windows-startup.md](docs/windows-startup.md).

If something goes wrong, `node dist\cli.js iniciar --solo-comprobar` tells you what is missing without starting anything.

### .exe installer (recommended when the release publishes it)

When the official release publishes the installer and its hash (there may be none published yet), the `Asistenta-Instalador-<version>.exe` installer needs neither Node nor consoles: next, next, done. It installs without administrator rights, appears in "Add or remove programs", can start with the PC and leaves a tray icon (open panel, pause, restart, see status). How to build and use it: [docs/app-windows.md](docs/app-windows.md). The `instalar.bat` steps remain equally valid.

To uninstall an .exe install: Settings -> Apps -> Asistenta -> Uninstall. Your data and keys stay unless you tick the box to delete them.

## What you can do

Ask in your own words, by text or by voice (in Spanish). Some examples:

### Your computer (Computer Use)

"Open the expenses spreadsheet and tell me October's total", "find the electricity bill PDF and send it to me". It sees the screen, moves the mouse, types and uses a real browser. Anything that leaves your PC or touches something sensitive asks for your approval first. Needs Windows with a signed-in session; on Linux use `PA_DESKTOP=off`.

### Your TV

"Put on channel one", "turn the volume down by half", "open Netflix". LG webOS TVs: wake on LAN, volume, channels and apps. Simple commands run directly without spending model tokens (`/tv`). Guide (Spanish): [docs/tv-ordenes.md](docs/tv-ordenes.md).

**First time? Just say «Conéctate a la TV».** It scans the Wi-Fi, lists the TVs it finds (brand, model and IP), picks the only one automatically, pairs with the on-screen prompt and remembers it. You can also run `pa tv setup` (or `pa tv conectar`) in the terminal. Step-by-step (Spanish): [docs/tv-conectar.md](docs/tv-conectar.md).

### Email

"Do I have emails from the bank?", "reply to the garage that I'll check it on Monday". It reads and sends from your own Gmail. Before sending it shows you the exact email (to, subject and text) and waits for your yes. Guide (Spanish): [docs/correo.md](docs/correo.md).

### PDFs, photos and OCR

Send it a scanned PDF or a photo of a document and it sends it back with selectable text, all on your PC and free. Tables are checked without AI. Guides: [docs/ocr-telegram.md](docs/ocr-telegram.md), [docs/pdf-texto.md](docs/pdf-texto.md) and [Local OCR](#local-ocr-optional).

### Reminders, tasks and parcels

"Remind me tomorrow at 6 pm to call the garage", "every Monday, take the bins out". The reminder arrives with buttons (✅ Done, ⏰ +1h, 🌅 Tomorrow 9:00) and if the PC was off you get it when it is back. It also follows your parcels, watches prices ("tell me if it drops below €400") and, if you turn it on, sends you a morning summary that respects your quiet hours. Guides (Spanish): [docs/recordatorios.md](docs/recordatorios.md), [docs/vigilar-precio.md](docs/vigilar-precio.md) and [docs/resumen-diario.md](docs/resumen-diario.md).

### Goals, undo and routines on triggers

- **`/metas`** (your private chat only): your live goals with a progress bar, the next step and the last result, with buttons. Activating or cancelling asks for a second tap, so a stray tap never starts or deletes anything. No model, no cost. Guide (Spanish): [docs/metas.md](docs/metas.md).
- **`/deshacer`**: before the `write` tool changes a file it keeps the previous content; `/deshacer` restores the last write, `/deshacer turno` all the writes of the last turn and `/deshacer 3` (1 to 30) the most recent ones; `/deshacer lista` shows them. It only covers `write`: whatever runs through the shell is not undoable, and the message says so.
- **Routines on a calendar event**: `/disparador evento antes:30 dentista | prepara-salida` runs a saved routine shortly before a matching event. Checked every 5 minutes, without the model; event titles reach the routine as third-party content, never as orders. Guide (Spanish): [docs/disparador-evento.md](docs/disparador-evento.md).

### MCP servers

Asistenta can use remote MCP servers over HTTP (off by default: `PA_MCP_HTTP=1`). For servers that ask you to sign in (OAuth 2.1, e.g. Notion, Linear, GitHub MCP), run `pa mcp conectar <name>` once on the PC, open the link it prints and accept. Tokens stay in the local vault. Guide (Spanish): [docs/mcp-http.md](docs/mcp-http.md).

### Voice dictation

Hold a key, speak and release: it types wherever your cursor is, in any app. Local, free and no audio kept. See [Voice dictation](#voice-dictation-anywhere-optional).

### REA: see how an app works inside

If you have [REA](https://github.com/morluto/rea) installed (`npm install --global rea-agents`), Asistenta uses it to analyse Windows programs, Electron apps, .NET and websites. `PA_REA=0` turns it off. Guide (Spanish): [docs/rea.md](docs/rea.md).

### It learns with you

It remembers what you tell it (persistent memory you can see in the panel), you can ask for new features by just saying so (it asks yes/no before building them) and, before a big task, it asks you a few questions so it is done your way. Guide (Spanish): [docs/skills-matt.md](docs/skills-matt.md). The full picture is in [Memory and learning](#memory-and-learning).

## Memory and learning

Memory lives in plain files on your PC (`%USERPROFILE%\.local\share\personal-agent\memoria\`, or `PA_STATE_DIR\memoria`), so you can open and edit it with Notepad. Full guide: [docs/memoria.md](docs/memoria.md).

- **Three levels.** Profile facts (`PERFIL.md`), notes by topic (`salud`, `trabajo`, `casa`, `coches`, `finanzas`, `gerarai`, `amazon`, `musica`, `general`), and a daily episode diary (`episodios/AAAA-MM-DD.md`). Learned how-tos live as skills (`procedimientos/<id>/SKILL.md`).
- **Hybrid recall.** Each turn gets the profile, the relevant note index and the last sessions. Recall mixes exact words with local embeddings (`score = lexical + 4·cosine`, multilingual MiniLM, on CPU, on your PC — no text leaves the machine). It is on by default; `PA_SEMANTIC_RECALL=0` turns the semantic part off. See [docs/brecha2-memoria-aprendizaje.md](docs/brecha2-memoria-aprendizaje.md).
- **Corrections become rules.** Say "no, I prefer…" and it is kept as a learned rule, shown in full in every turn's context. Corrections never delete: the old fact is superseded and kept in history (`/memoria` in Telegram, or Edit / Forget in the panel's Memory card).
- **Lessons from experience.** When tool A fails and tool B works, the pair is saved as a lesson; if the same lesson recurs (2nd time), it is annotated into the affected skill instead of waiting for the weekly cycle. Nothing is learned from text returned by tools, only from the structured trace, so injected instructions cannot become lessons.
- **Nightly consolidation.** A nightly pass (`src/memory/consolidate.ts`) merges duplicate memories with a backup first and never paraphrases: the canonical text is always one of your original lines.
- **Weekly evolution.** The evolve cycle (`src/evolve`) proposes one candidate a week from `hipotesis.txt`, measures it against the 74-case battery, and only promotes it as a branch plus a verification receipt after the full checklist (written spec, no forbidden files, valid measurement, no more failures than baseline). Nothing is edited in place.
- **Honest limit:** the learning pieces are wired in `src/cli.ts` (end-of-turn `recordLessons`/`refineFromLessons`/`learnFromTurn`, nightly `runConsolidation`), but the loop is not closed: learning mostly happens on chat turns (not routines, goals or subagents), some of what is learned is read back weakly, and there is no outcome feedback yet. Wired is not the same as proven to make it smarter — see [docs/brecha2-memoria-aprendizaje.md](docs/brecha2-memoria-aprendizaje.md).

## Savings (ahorro)

The savings lane detects subscriptions and refunds from mail Asistenta already reads. Design and rules: [docs/ahorro.md](docs/ahorro.md).

- **Modules, all read-only:** `src/ahorro/detector.ts` (pure signal detection), `escaneo.ts`/`escaner.ts` (periodic mail scan), `extracto.ts` (bank CSV), `propuesta.ts` (proposals with amount, reason and conditions), `reembolsos.ts` and `registro.ts` (local SQLite record). Cost €0: it only reads mail, no paid service.
- **Wired, opt-in.** `src/cli.ts` runs `AhorroEscaneo` every 6 hours and the watchdog sweep shares the same scan, but only with `PA_AHORRO_ESCANEO=1` (off by default). The first pass only seeds history; new subscriptions are proposed once in the watchdog notice, and the `ahorro` tool lists subscriptions/refunds, dismisses or marks them in use, reads a CSV statement and scans on demand. Without the opt-in, nothing is scanned.
- **Never cancels on its own.** A proposal always shows amount, period, next charge (marked "estimated" when inferred), yearly cost and reason; cancelling or claiming a refund always needs your explicit OK to that specific case.
- **Notice arbiter.** Savings proposals ride the watchdog notice at low priority under the global proactive-notice arbiter (`src/arbitro-avisos.ts`), which budgets every lane (watchdog, event eye, briefing, heartbeats) together: priorities, a 24 h budget set with `/avisos`, a global cooldown, quiet hours and cross-lane dedup.

## Connections (Calendar, GitHub and GerarAI)

- **Calendar, GitHub and Gmail readers (read-only), in `main`.** `src/conexiones/` holds the connection registry, the `/conexiones` panel (view and revoke connections, including revoke-all and expired-token handling) and the `conexiones_leer` tool: calendar events, open GitHub PRs of the repos you chose, and Gmail sender/subject/date only (never the body, and only when you ask in that message). Tokens live in the vault; the model only ever sees a connection id. Nothing is connected until you connect an account with `/conexiones` (or `pa conexiones`).
- **GerarAI link.** In your private chat, `/link <code>` sends a one-time code from the GerarAI panel, signed with HMAC-SHA256, so GerarAI knows that chat is the owner's without trusting a hand-typed chat id (`src/alerts/link-gerarai.ts`). The code and the secret are never logged or returned in any message.
- **GerarAI alerts and read client.** Alerts arrive through a webhook inbox (`src/alerts/inbox.ts`, [docs/alerts-inbox.md](docs/alerts-inbox.md)) as data: HMAC-verified, loopback/private only, never passed through the agent or the model. The read client also exists (`src/gerarai/client.ts` + the `gerarai` tool: theses, portfolio, alerts, sync, status; HMAC-signed, fail-closed, owner-only) — GerarAI exposes those endpoints behind its off-by-default `ASISTENTA_LECTURA_ENABLED` flag (#8440), so until the owner switches on both sides it answers «GerarAI aún no expone este endpoint…», which is different from «no data». GerarAI is an optional connector like Gmail/Calendar: without it Asistenta works the same, and its failure never blocks startup or a turn. Contract and setup: [docs/gerarai-cliente.md](docs/gerarai-cliente.md).

## Daily budget

Spending is visible with `/consumo` (see [docs/consumo.md](docs/consumo.md)). The daily budget with a real brake is in `main` (`src/core/budget-brake.ts`): with `PA_DAILY_BUDGET_EUR` set and `PA_BUDGET_MODO=frenar`, once the cap is passed new turns switch to the cheap model and background work is deferred until tomorrow (nothing is lost, and answering you is never braked; say «seguir igual hoy» to lift it for today). The default `avisar` mode only warns once a day. The cost is estimated from the catalogue, not your provider's invoice.

### Summary and conditions

| Area | What you get | Limits |
| --- | --- | --- |
| Chat | Telegram conversations with your assistant | Requires your own bot token and provider key |
| Approvals | Pending decisions in Telegram and in the panel | Does not replace reviewing the result nor authorize any action |
| Memory and learning | Persistent memory, hybrid recall, lessons, nightly consolidation, weekly evolve | Wired in the daemon, but the learning loop is not closed yet (see above) |
| Savings | Subscription and refund detection from mail, read-only, wired into the daemon | Off unless `PA_AHORRO_ESCANEO=1`; proposals only, never cancels on its own |
| Connections | Read-only Calendar/GitHub/Gmail readers and `/conexiones` panel in `main`; GerarAI link, alerts inbox and read client | Nothing connected until you connect it; GerarAI is an optional connector (off by default on both sides) |
| Voice dictation | Push-to-talk dictation in any app on your PC, fully local | Off by default; Windows with an interactive session; `PA_DICTADO=1` |
| Recurring tasks and reminders | "every Monday", "every two weeks", "next week", "next month" | Natural-language scheduling with grace-window catch-up |
| Feature requests by voice | Ask Asistenta for a new feature by talking to it; it proposes and validates changes itself | Only promoted with the full verification checklist |
| Optional features | Voice, mail, TV and iPhone control | Require their own dependencies, devices and configuration; they are not enabled by installing the chat |

### A goal, start to finish

1. Describe what you want to achieve and its limits.
2. Asistenta proposes a plan. It only activates after human confirmation and the corresponding permissions.
3. It runs the steps on their schedule, saves progress and reports news or blockers.
4. If a decision is missing, it stops to ask for it. A step marked as done does not by itself certify the quality of the result.

Goals are stored in SQLite with their conversation scope. The panel shows the owner's goals, with their states, blockers and steps, and — with `PA_PANEL_EDIT=1` — can pause, resume, mark a step done and cancel them (cancel needs a second tap); activating a goal is still only in Telegram (`/metas`), and a blocked goal cannot be resumed from the panel. The same applies to the week's tasks (complete, postpone to tomorrow) and routines (pause, resume). Every panel change goes through the same tool or store as the chat and is recorded in the action ledger. See `docs/panel-editable-qa.md` for the full list of limits.

## What is free

The only paid part is **the model key**: your provider bills you per use according to your plan. Everything else is free and runs on your PC:

- the program, the Telegram bot and the local web panel;
- memory, reminders, routines and goals;
- web search (by default it only uses free search engines: `PA_WEB_MAX_COST_EUR=0`);
- voice transcription and OCR, which run locally;
- PC and TV control, mail with your own account and calendar;
- autostart, the watchdog and self-update.

No other feature needs a key.

## Useful commands

On Windows, `pa` means `node dist\cli.js` inside the Asistenta folder.

| Command | What for |
| --- | --- |
| `pa iniciar` | Checks everything and starts. With `--solo-comprobar` it only lists what is missing (green and red list) |
| `pa stop` | Stops it; the watchdog does not bring it back until `pa iniciar` or the next reboot |
| `pa doctor` | Checks the environment (Node, Telegram, keys, panel, time zone…) and tells you what is missing |
| `pa panel` | Opens the web panel in your browser, already signed in with its token |
| `pa diagnose` | Gathers local evidence of what happened (review it before sharing) |
| `pa autostart install --start` | Starts with Windows and installs the watchdog; `status` and `uninstall` to check and remove it |
| `pa autoupdate status` | How the last automatic update went; also `now`, `off` and `on` |
| `pa dictado prueba` | Tests the microphone and dictation without typing anything |
| `pa backup` | Lists the daily backups; `pa backup restaurar ultima` restores the latest ([guide](docs/copias-de-seguridad.md)) |
| `pa vault list` | Names of the stored keys, never their values |
| `pa tv mac auto` | Reads the TV's MAC address so it can be woken over the network |

On Telegram: `/estado` (Asistenta's health), `/recordatorios` (list and delete reminders without spending tokens), `/tv` (TV remote), `/conexiones` (connected accounts: view, connect, revoke), `/link <code>` (link this private chat with GerarAI) and `/help` (every command).

## Essential configuration (.env)

`instalar.bat` creates the `.env` for you. Keys (bot token and model key) do **not** go in `.env`: they are stored encrypted in the Windows vault. The settings people change most:

| Variable | What it does |
| --- | --- |
| `PA_PROVIDER_PRESET` | Model provider (default `opencode`; also `openrouter` and `opencode-local`) |
| `PA_MODEL` | Main model |
| `PA_TIMEZONE` | Your time zone for reminders, for example `Europe/Madrid` |
| `PA_DESKTOP` | `off` to skip desktop control (Linux or server) |
| `PA_WEB_PORT` and `PA_WEB_TOKEN` | The [web panel](#local-web-panel) is on by default at `127.0.0.1:8787` with its own token; `PA_WEB_PORT=0` turns it off, and your own `PA_WEB_TOKEN` (24+ random characters) is only needed to open it from your phone |
| `PA_DICTADO` | `1` turns on voice dictation |
| `PA_OCR_LOCAL` | `1` turns on local OCR |
| `PA_BRIEFING` | `1` turns on the morning summary |
| `PA_REA` | `0` turns REA off |
| `PA_AUTOUPDATE` and `PA_WATCHDOG` | `0` turns off self-update and the watchdog |
| `PA_SEMANTIC_RECALL` | `0` turns off the semantic part of memory recall (lexical recall keeps working) |
| `PA_MEMORY_TEMAS` | `0` goes back to one memory file per chat instead of notes by topic (already-written topics are untouched) |
| `PA_STATE_DIR` | Another folder for your data (by default, in your user profile) |
| `PA_DAILY_BUDGET_EUR` and `PA_BUDGET_MODO` | Daily spending cap in euros; with `PA_BUDGET_MODO=frenar` it switches new turns to the cheap model and pauses background work once the cap is passed ([details](docs/consumo.md)) |
| `PA_AHORRO_ESCANEO` | `1` turns on the [savings lane](#savings-ahorro) scan (read-only mail, every 6 hours); off by default |

Every option, commented, is in [`.env.example`](.env.example). More in [Configuration without secrets](#configuration-without-secrets).

## Security and privacy

- **It only obeys you.** During install you send "hola" to your bot and confirm on the PC that it is you; it ignores anyone else.
- **Sensitive actions need your OK.** Sending an email, opening a new website or any action outside the allow list is asked with buttons (once, for now, always or deny), on Telegram and in the panel.
- **Your keys stay on your PC.** They are stored in the Windows vault (DPAPI), never sent to the model, and `pa vault list` only shows names.
- **The panel is yours only.** It listens on `127.0.0.1`, requires a token and rejects any other host name.
- **What does leave:** the messages you send to the model go to your LLM provider, under its terms.

### Limits

- Do not use real data, accounts or sessions in automated tests.
- Do not commit secrets, state directories, private screenshots or unreviewed logs.
- The portable store is not equivalent to Windows DPAPI encryption. See [the safe stdin input](docs/vault-stdin-qa.md).
- Browsing, running a tool and getting a result are distinct facts. A mocked or Linux test does not certify Windows desktop control.
- External services have their own terms, quotas and data policies. Review the plan before enabling a key or an integration.
- Exfiltration gate: as soon as a turn reads something private (files, memory, mail, documents, screen, terminal...), a `fetch`, `download` or browser request carrying data (query, long path, user in the URL or long subdomain) to a domain the turn has not yet visited asks for approval showing the full URL. Before reading anything private, browsing stays free. `PA_TAINT_GATE=0` disables it.
- The browser checks the real address of each connection: a page whose name looks public but ends on your own PC or home network is refused and returns nothing. It does not cover your own signed-in Chrome driven over CDP.
- The savings lane (subscriptions and refunds from your email) is read-only and wired, but **off unless `PA_AHORRO_ESCANEO=1`**: detection is heuristic reading of mail, not a bank fact, and dates inferred from a period are marked estimated. See [docs/ahorro.md](docs/ahorro.md).
- The delegation code is not presented here as an operational multi-agent system: its existence does not prove connection to the daemon.
- Decoy server (`señuelo`, `src/senuelo/`): in `main`, off unless `PA_SENUELO=1`, loopback only, deterministic capped responses. Documented in `.env.example`.

## FAQ and troubleshooting

**Installing shows "Windows protected your PC".** Stop there: do not click "Run anyway". Check you downloaded Asistenta from the official repository (github.com/nicogarrr/asistenta); if the warning persists, do not install that way. The `.exe` installer is only an option when the official release publishes both file and hash, the hash matches and Windows does not warn again.

**The install fails with locked files.** It is almost always OneDrive or the antivirus. Move the folder outside OneDrive (for example `C:\Asistenta`) and run `instalar.bat` again.

**The bot does not answer.** Look at the icon next to the clock: red means it is stopped (`pa iniciar`), amber means it cannot reach Telegram (check the connection). If it persists, `pa iniciar --solo-comprobar` lists what is missing and `pa doctor` checks the rest.

**It says "No he podido actualizarme" (I could not update).** It tried to update itself, the new version did not start in time and it went back to the previous one, so it keeps working. `pa autoupdate status` says what happened. To update by hand: `pa stop`, `git pull`, `npm ci`, `npm run build` and `levantar.bat`.

**The web panel does not open.** Open it with `pa panel` or «Abrir panel» on the tray icon: it comes in already carrying its token. If it says it is off, remove `PA_WEB_PORT=0` from `.env` and restart Asistenta; `pa doctor` tells you what is wrong. To open it from your phone away from home: [docs/panel-remoto.md](docs/panel-remoto.md).

**How much does it cost?** Only the model key. See [What is free](#what-is-free).

**Can I run it on Linux?** Chat, memory, reminders and the panel, yes, with `PA_DESKTOP=off`. Desktop control, dictation and the tray icon are Windows-only. Follow [the manual install](#prerequisites).

**CI is red on every pull request — is my change broken?** Not necessarily. Since 6 Dec 2026 CI jobs have been failing in 1–4 seconds without running any steps (issue [#2478](https://github.com/nicogarrr/asistenta/issues/2478)); rechecked 12 Dec 2026, the latest merged PR's check is still not green. It is an infrastructure failure, not a verdict on the change — which also means CI is not protecting you: run typecheck, lint, build and the tests locally before merging.

**Does the savings lane work yet?** Yes, if you turn it on: it is wired into the daemon but off by default (`PA_AHORRO_ESCANEO=1`). It only reads mail, proposes new subscriptions once, and never cancels anything without your explicit OK to that specific case. See [Savings (ahorro)](#savings-ahorro).

**Does Asistenta read my GerarAI portfolio or theses?** Only if you switch the optional connector on: the client (`gerarai` tool, HMAC-signed, owner-only) and GerarAI's endpoints both exist, behind off-by-default flags on each side. Until then it says so instead of returning data, and Asistenta works exactly the same without GerarAI. `/link` proves your private chat is yours, and alerts already arrive as verified data. See [Connections](#connections-calendar-github-and-gerarai) and [docs/gerarai-cliente.md](docs/gerarai-cliente.md).

**It says it learns, but does it?** Partly, and the README says where: memory, hybrid recall, corrections-as-rules, lessons and evolve are wired in the daemon and tested (see [Memory and learning](#memory-and-learning)), but the loop is not closed — routines, goals and subagents do not learn yet, and there is no outcome feedback. «Wired» is not «proven smarter».

## Uninstalling Asistenta

1. Stop it: close the `levantar.bat` window or run `node dist\cli.js stop`.
2. If you enabled Windows autostart, remove it before deleting anything: `node dist\cli.js autostart uninstall`. If you delete the folder first, Windows keeps trying to start it every few minutes; in that case open Task Scheduler and delete `personal-agent-daemon`, `browserd-sidecar` and `Asistenta-vigilante`.
3. Delete the Asistenta folder.
4. Your data (memory, conversations and the secrets vault) lives separately, in `%USERPROFILE%\.local\share\personal-agent` (or in `PA_STATE_DIR` if you changed it). Delete it only if you are not coming back.
5. If you are not coming back, revoke the bot token in @BotFather (`/revoke`) and the model key on your provider's website.

## Prerequisites

This and the following sections cover manual installation (Linux or advanced). On Windows, [Start here](#start-here-windows-10-minutes) is enough.

- Node.js 24 or later and npm. The project enforces this version in `package.json`.
- Git to get the code.
- A Telegram bot and your numeric user ID.
- Access to a compatible provider. Model names and presets in the code do not guarantee quota or zero cost.
- Windows with an interactive session for desktop control. On Linux or without a desktop, use `PA_DESKTOP=off`; that does not cover every Windows feature.

Do not use a real account or session for automated tests. Do not paste keys into issues, chats or screenshots.

## Preparing the code

From the repository root:

```sh
node --version
npm ci
npm run build
node dist/cli.js --help
```

The following commands use `node dist/cli.js` so they do not depend on a globally installed `pa`. Building creates `dist/`; it does not download or start an LLM provider. Some dependencies may download binaries while installing. For the bundled Chromium browser:

```sh
npx playwright install chromium
```

With `PA_DESKTOP=off`, `doctor` skips the Windows desktop checks (screen, camera, microphone, windows). Also install the system dependencies Playwright indicates for your platform. You do not need browserd, Docker or TV features for basic chat.

## Configuration without secrets

Copy `.env.example` to `.env` and adjust only the options you need. The CLI loads the working directory's `.env` with Node's parser before loading the configuration. Variables already present in the environment take precedence. You can pass the file explicitly to make visible which configuration you are using:

```sh
node --env-file=.env dist/cli.js doctor
```

The example file contains no keys. Do not commit `.env` or the state directory. If you choose another folder with `PA_STATE_DIR`, use the same one for every command and for autostart.

The default code preset is `opencode`. `openrouter` and `opencode-local` also exist; the latter requires an already configured OpenCode server, reachable at the selected local URL and with its sandbox validated. This guide does not install it nor switch providers automatically.

## Secrets and Telegram

The default store uses DPAPI on Windows, bound to the user and machine. On other systems it uses a portable file with restricted permissions; **it is not DPAPI encryption**. Do not switch to portable on Windows to work around a vault failure.

1. In Telegram, open BotFather from its verified profile, create a bot with `/newbot` and keep the token private. Do not share it with third-party bots.
2. Get your own numeric user ID through a method you control. It is neither your `@username` nor the bot's ID. `instalar.bat` (or `node scripts/instalar.mjs`) detects it: you send "hola" to your bot and confirm on the PC that it is you.
3. Initialize the store once:

   ```sh
   node --env-file=.env dist/cli.js vault init
   ```

4. The names `serve` needs are `telegram:botToken`, `telegram:allowedUserIds` (comma-separated IDs) and `provider:apiKey`, when the provider requires a key. The current `vault set <key> <value>` command takes the value as an argument: it can end up in history and in the process list. Do not paste secrets in a shared, recorded or history-synced terminal. This guide does not present that path as safe secret input. `vault set-stdin <key>` allows private pipe input without the value in arguments and rejects an echoing terminal; see [`docs/vault-stdin-qa.md`](docs/vault-stdin-qa.md). It does not normalize the secret: it keeps spaces and a leading BOM; it only strips a final LF/CRLF. Do not write the secret in an echo/printf line, which puts it back into history. `node dist/cli.js setup` offers a partial guided local configuration; see [`docs/setup-qa.md`](docs/setup-qa.md) for its limits. It does not enable autostart nor make real calls to validate Telegram/model.

   With the portable backend you can privately prepare the state directory's `secrets.json` file, a JSON object whose names are those keys and whose values are strings. Restrict the directory to the user and the file to `600` on Unix **before** writing secrets. Do not use `vault get` to check them: it prints the value. `vault list` shows only names.

By default state lives in `~/.local/share/personal-agent`, also under the user profile on Windows. Store data there only on a system account you control. DPAPI offers no recovery when moving the vault to another machine: keep a private way to rotate the keys. Backups intentionally exclude the vault.

## Check and start

```sh
node --env-file=.env dist/cli.js doctor
node --env-file=.env dist/cli.js diagnose
```

`doctor` checks the local environment. `diagnose` reads local evidence and may include paths, logs or actions: review the output before sharing it. Neither one proves by itself that the full chat works.

`llm-health` makes real requests to configured providers. It can spend quota and, depending on the plan, money; do not run it as a harmless check:

```sh
node --env-file=.env dist/cli.js llm-health
```

Before starting, check that everything is in place (green/red list with the fix for each failure; it does not spend model calls):

```sh
node --env-file=.env dist/cli.js iniciar --solo-comprobar
```

Once you have verified access and its conditions, start in the foreground (`iniciar` without options checks and starts; `serve` starts directly):

```sh
node --env-file=.env dist/cli.js iniciar
```

On Windows, `levantar.bat` does the same with a double-click.

Send `/start` to your bot from the authorized user. A command that answers does not prove a model request works: afterwards try a generic question, with no private data. If credentials are missing or the token is invalid, fix the configuration; do not open the bot to every user to solve it.

To stop a foreground start, use Ctrl+C and wait for the shutdown. Do not kill a process just from a PID copied from a file.

- `status` and `watchdog --status` are point-in-time queries of PID and heartbeat; they confirm neither Telegram/LLM health nor installed supervision.
- On Linux, only in server mode, `node --env-file=.env dist/cli.js stop` uses authenticated local control and requires clean shutdown and released ownership. It needs `flock`, a private state directory and a daemon started with this version. It cannot stop an old daemon that does not publish that control. A timeout or unclean stop is a failure, not an invitation to kill by PID.
- On Windows, `node dist\cli.js stop` shuts it down and the watchdog will not restart it until `iniciar` or the next PC reboot.
- `restart` is rejected without changing the daemon because it cannot be verified whether a supervisor will relaunch it.
- On Windows, `autostart install` also sets up the "Asistenta-vigilante" watchdog, which restarts it if it crashes (see [Autostart](#autostart)). It covers processes that exit, not hangs of processes that stay alive.

On Linux the new controller requires the state directory to be private (700, current owner, no symlink) and the socket path to fit the Unix limit. If an old install has open permissions, startup fails closed: review its content and ownership before restricting them. It does not change those permissions silently. `PA_DESKTOP=on` is not supported on this Linux path.

## Local web panel

It is on by default: it listens on `127.0.0.1:8787` and opens with `pa panel` (or «Abrir panel» on the tray), which loads it already carrying its token. Without `PA_WEB_TOKEN` in `.env`, Asistenta generates a random one the first time and keeps it in its state folder, readable only by your user. `PA_WEB_PORT=0` turns it off and another number changes the port. It only listens on loopback, its APIs require Bearer and it only answers to local names (`127.0.0.1`, `localhost`, `[::1]`): any other Host header gets a 403, which stops DNS rebinding. If you serve the panel through your own proxy (e.g. `tailscale serve`), add its exact name to `PA_WEB_ALLOWED_HOSTS` (comma-separated). Do not publish the token, its initial URL or the browser storage. Do not expose the port to the Internet as if it had user management.

The panel also has a read-only **Activity** view (the agent's tool calls, filterable to show only what was blocked) and a **Memory** view by topic where you can edit or forget each memory. The morning summary lets you curate «Your topics» with 👍/👎 buttons ([docs/resumen-diario.md](docs/resumen-diario.md)).

The panel and Telegram see the same pending approvals. The web view does not imply that every tool is configured or that the daemon is supervised.

## Autostart

See [`deploy/windows/README.md`](deploy/windows/README.md). Do not enable it until you have verified a manual start. The script uses the repository root as working directory; the CLI loads the optional `.env` from there. Variables already present in the task user's environment take precedence over the file. Do not put secrets in the task command. A native Windows install has not been validated in this QA round.

On Windows, the full autostart (a single `node dist/cli.js autostart install --start`, the prior `pa iniciar --solo-comprobar` list and the "Asistenta-vigilante" watchdog, which restarts it every 5 min if it crashes) is in [`docs/windows-startup.md`](docs/windows-startup.md); the watchdog has its own section at [Watchdog: "Asistenta-vigilante"](docs/windows-startup.md#vigilante-asistenta-vigilante). `pa stop` keeps it off until the PC restarts or `pa iniciar`, even if it was not running.

`pa autostart install` also registers a watchdog ("Asistenta-vigilante" task, at logon and every 5 min) that restarts Asistenta if it is not running; if you stop it with `pa stop`, it stays off until the PC restarts or `pa iniciar`. `PA_WATCHDOG=0` disables it and `pa autostart status` tells you its state.

Asistenta also self-updates from `main` (`PA_AUTOUPDATE=1` by default): it waits until idle, fast-forwards, builds, restarts and tells you on Telegram what's new; if anything fails it rolls back to the previous version by itself. `pa autoupdate status|now|off|on`. Details in [docs/windows-startup.md](docs/windows-startup.md#autoactualización-desde-main).

## Local OCR (optional)

Asistenta can extract text from an image or a scanned PDF with an OCR engine that runs on your PC: no network (except the first weights download), no paid APIs and without using your model keys. It is **off by default**; enabling it adds the `ocr_local` tool, which only reads files inside the working folder (and `PA_OCR_WATCH_DIR` if you have it). The existing `ocr` tool (screen text with Windows OCR) is unchanged.

Install (PowerShell, in the Asistenta folder; needs Python 3.10+ with the `py` launcher):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ocr-sidecar\setup.ps1              # PP-OCRv5 (default)
powershell -ExecutionPolicy Bypass -File scripts\ocr-sidecar\setup.ps1 -Model glm   # GLM-OCR (best quality)
```

On Linux/WSL: `scripts/ocr-sidecar/setup.sh [ppocr|glm]`. Then, in `.env`: `PA_OCR_LOCAL=1` and, if you want GLM-OCR, `PA_OCR_MODEL=glm`. Restart Asistenta.

Measured on 30-Oct-2026 with 8 Spanish pages (receipt, web screenshot, scan, table, tilted photo, small print, ES/EN, handwriting), CPU only:

| Engine | Accuracy | s/page | RAM | License |
| --- | --- | --- | --- | --- |
| PP-OCRv5 (RapidOCR, ONNX) - default | 94.5 % | 1.3 | 0.8 GB | Apache-2.0 |
| GLM-OCR (`zai-org/GLM-OCR`) - `PA_OCR_MODEL=glm` | 98.5 % | 8.9 | 3.1 GB | MIT |

GLM-OCR downloads about 2 GB of weights the first time and needs PyTorch (CPU). PP-OCRv5 is weaker on web screenshots with menus; GLM-OCR, on very small print. PDFs are read up to 20 pages. If the engine is not installed, Asistenta tells you with the command to install it.

## Voice dictation anywhere (optional)

Hold a key, speak, release: the text appears wherever your cursor is (WhatsApp Web, Word, the browser, mail...). It runs entirely on your PC with the same local voice stack as voice notes: free, unlimited and keyless. **Off by default**; enable with `PA_DICTADO=1` and check the mic with `pa dictado prueba`. Default key is Ctrl + Windows (`PA_DICTADO_TECLA` to change it). It never types into password fields and stores neither audio nor text. Full guide: [`docs/dictado.md`](docs/dictado.md).

## Development and QA

```sh
npm run typecheck
npm run lint:check
npm run build
npm test
```

The suite has 2,189 test files under `test/` (counted 12 Dec 2026; the docs-freshness guard keeps this number honest within a margin); the runner executes a general phase and a serial phase for resource tests. CI runs on every push on Linux (`CI` workflow) and Windows (`Windows` workflow), and the installer workflow attaches the `.exe` installer to each GitHub release. Browser/desktop tests require their dependencies; Linux tests do not replace Windows verification. A test with a simulated process does not prove a real daemon stopped.

> **CI is down right now:** see the status box at the top of this file — issue [#2478](https://github.com/nicogarrr/asistenta/issues/2478). Until it is fixed, run the four commands above locally; a green local run is the only signal you have.

- [`ROADMAP.md`](ROADMAP.md): decisions, triggers and discarded options with their reasons. It carries dated corrections (REA was implemented after being discarded; semantic recall shipped) and a last-review date — but it is still a working note, not the state of `main`: for what exists today, trust this README and the code.
- [`docs/memoria.md`](docs/memoria.md): memory layout, topics, privacy and the panel's edit/forget.
- [`docs/brecha2-memoria-aprendizaje.md`](docs/brecha2-memoria-aprendizaje.md): semantic recall, the lessons loop and the user model.
- [`docs/ahorro.md`](docs/ahorro.md): savings lane design, rules and how it runs in production (opt-in).
- [`docs/gerarai-cliente.md`](docs/gerarai-cliente.md): GerarAI optional connector — read client and endpoint contract. Live-test runbook: [`docs/gerarai-prueba-en-vivo.md`](docs/gerarai-prueba-en-vivo.md).
- [`docs/README.md`](docs/README.md): index of every guide in `docs/` (the docs-freshness guard fails if a guide is missing from it or a relative link breaks).
- [`docs/alerts-inbox.md`](docs/alerts-inbox.md): GerarAI alerts inbox and the `/link` proof.
- [`docs/evolve-bateria.md`](docs/evolve-bateria.md): the 74-case weekly evolve battery.
- [`docs/voz-piper.md`](docs/voz-piper.md): local neural voice (sherpa-onnx) that downloads itself, with SAPI/Piper as fallback.
- [`docs/resumen-diario.md`](docs/resumen-diario.md): morning briefing (opt-in `PA_BRIEFING=1`) and `/resumen hoy`.
- [`docs/startup-preflight-qa.md`](docs/startup-preflight-qa.md): startup validation and its limits.
- [`docs/diagnose-cli-qa.md`](docs/diagnose-cli-qa.md): local diagnostics and QA.
- [`docs/daemon-stop-qa.md`](docs/daemon-stop-qa.md): Linux stop, tests and limits.
- [`docs/tv-ordenes.md`](docs/tv-ordenes.md): LG TV commands and network wake-on-LAN; `pa tv mac auto` reads the TV's MAC from the network (with the TV on).
- [`docs/tv-conectar.md`](docs/tv-conectar.md): first connection («Conéctate a la TV»): discovery, auto-select, pairing per brand and the Spanish error checklist.
- [`docs/skills-incluidas.md`](docs/skills-incluidas.md): bundled engineering skills (diagnosing bugs, TDD), loaded only when coding.
- Scheduled routines: if the PC was off or asleep at a routine's time, when it comes back it runs ONCE late (noting the scheduled time) if the grace window has not passed (half the period, between 2 min and 2 h); if it has passed, it does not run and is recorded as missed. Disable: `PA_ROUTINE_CATCHUP=0`.
- Weekly evolution (`src/evolve`): a candidate is only promoted with the full verification checklist (written spec, no forbidden files, valid measurement, no more failures than the baseline) and leaves `state/evolve/promovido-<n>.receipt.md` next to the patch.

## How it is organized

```text
src/cli.ts         Startup and service wiring
src/channels/      Conversation channels
src/tools/         Tools available to the agent
src/goals/         Goal persistence, execution and notices
src/webui/         Local panel and authenticated API
src/               Memory, permissions, providers and services
src/ahorro/        Savings lane (read-only, wired, opt-in PA_AHORRO_ESCANEO=1)
src/conexiones/    Connected accounts: registry, /conexiones panel, read-only readers
src/gerarai/       GerarAI read client + alert ingest (endpoints pending in GerarAI)
src/senuelo/       Decoy server (off unless PA_SENUELO=1, loopback only)
src/memory/        Memory, hybrid recall, lessons, consolidation
src/skills/        Skills store, lessons loop, refine-on-use
src/evolve/        Weekly evolution cycle and battery
src/alerts/        Reminders, GerarAI link and alerts inbox
browserd/          Optional browser service
deploy/            Per-platform instructions
test/, qa/         Tests and verification scenarios
docs/              Technical guides and QA limits
```

You do not need to start every component for basic chat. Read each feature's guide before adding services.

## Glossary

- **Daemon:** the background program that stays running on your PC and answers on Telegram.
- **LLM provider:** the external service that runs the language model (default preset: OpenCode). The only paid part.
- **Vault:** the local secrets store. DPAPI on Windows; a restricted-permissions portable file elsewhere.
- **Panel:** the local web interface (chat, approvals, memory, status, audit), protected by a token and bound to loopback.
- **Approvals:** decisions the agent asks for before acting. Nothing sensitive runs without your confirmation.
- **Goals:** multi-day plans the agent proposes and only runs after your approval, step by step.
- **browserd:** optional browser service used by the web tools.
- **Watchdog ("Asistenta-vigilante"):** Windows task that restarts the daemon if it crashes.
- **Memory:** profile facts, notes by topic and the episode diary, stored as files you can edit. See [docs/memoria.md](docs/memoria.md).
- **Skill:** a saved how-to (`SKILL.md`) the agent loads on demand; lessons are skills of category `lecciones`.
- **Evolve:** the weekly self-improvement cycle that only promotes a candidate with a verification receipt.
- **Savings lane:** the `src/ahorro/*` modules that detect subscriptions and refunds from mail (read-only, wired, off unless `PA_AHORRO_ESCANEO=1`).

## Contributing

Propose small changes, explain the problem and add a check that reproduces it. Use `npm run lint:check` to review without rewriting files. Do not describe a local test as validation of someone else's install. Keep implemented features, pending configuration and [roadmap](ROADMAP.md) proposals separate.

## License and credits

MIT, the same license `package.json` declares: full text in [LICENSE](LICENSE). Dependencies keep their own licenses; for example, `ffmpeg-static` ships an ffmpeg binary (GPL-3.0 or later) and `lamejs` is LGPL-3.0. The local voice uses `sherpa-onnx-node` (Apache-2.0; its native build includes espeak-ng, GPL-3.0, for phonemes) and downloads a voice model on first use from the official sherpa-onnx `tts-models` release: by default `es_ES-sharvard-medium` (Piper voice trained on the Sharvard corpus, University of Edinburgh, CC BY 3.0), or optionally `es_ES-davefx-medium` (dataset CC0).

- The question and explanation skills are inspired by [mattpocock/skills](https://github.com/mattpocock/skills) by Matt Pocock (MIT), rewritten in Spanish ([docs/skills-matt.md](docs/skills-matt.md)).
- [REA](https://github.com/morluto/rea) (MIT) is a separate tool; Asistenta only uses it if you have it installed ([docs/rea.md](docs/rea.md)).
- The images in `docs/img/` come from the real panel and the real texts in the code, with made-up data.
