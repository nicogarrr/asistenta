/**
 * Computer Use micro-benchmark (run AFTER `npm run build`).
 *
 *   node scripts/cua-bench.mjs
 *
 * It imports from ../dist, so the measured code is the built one. Nothing here
 * touches a real desktop: the frames are synthetic PNGs and the WindowsScreen
 * capture/size PowerShell calls are an injected runner that answers instantly.
 *
 * What is measured:
 *
 * 1) Five actions on the SAME (before, after) frame pair, each with its own ROI.
 *    BEFORE the change, verifyBatch re-ran the whole comparison once per ROI:
 *
 *        before = 5 cold diffs      (one compareFrames per action)
 *        after  = 1 diff (5 ROIs)   (compareFramesMany, decoded once)
 *
 *    So the invocation counter below should read 1 for the "after" mode.
 *
 * 2) PowerShell compare-script build cost: one script with an array of ROIs vs
 *    five single-ROI scripts.
 *
 * 3) screenSize cache: a click flow calls screenSize() before a capture whose
 *    JPEG already carries the native size. BEFORE = a PA_SIZE round trip per
 *    action (3 for "cold + 2 captures"). AFTER = the capture fills the cache,
 *    so two consecutive captures cost ONE PA_SIZE (the initial cold lookup).
 *
 * 4) windows tool spawn count. BEFORE each query paid 2-4 cold powershell.exe
 *    processes (a foreground probe + a Get-Process list, and for controls a UIA
 *    script plus a separate DPI probe). AFTER one shared persistent host and the
 *    folded probes cost: list = 1, controls (no match) = 1, controls (match) = 2.
 *
 * 5) FrameBaseline. BEFORE every verified action captured its own `before` frame
 *    (2 captures per action). AFTER the post-action frame is remembered and, when
 *    it is fresh and from the same virtual desktop, reused as the next `before`
 *    (N + 1 captures for N actions). Reuses and the stale/origin guards are
 *    counted below.
 *
 * 6) VirtualBounds multi-monitor derivation. A synthetic capture from a desktop
 *    at origin (-1920,0), 3840x1080 shows that WindowsScreen.screenSize() and
 *    screenshot() carry the virtual origin, and that a model click at (100,50)
 *    on the left monitor maps to physical (-1620,150) instead of primary-only
 *    coordinates.
 *
 * 7) OCR over the shared persistent host. BEFORE every ocrImage call paid a
 *    cold powershell.exe (process start + script parse, hundreds of ms on a
 *    real PC). AFTER the OCR reuses the persistent host (ps-host) that verify
 *    and windows already share: N reads cost ONE host start and ZERO cold
 *    processes, and a dead host falls back to the old path after 3 tries.
 *
 * 8) Batch verification settle. BEFORE one fixed sleep of the whole
 *    PA_VERIFY_SETTLE_MS budget, always. AFTER adaptive polling (~60 ms) that
 *    stops when the verdict is STABLE (same done+changed twice): a fast-
 *    settling batch pays ~130 ms instead of 600, an inert screen still waits
 *    the full budget before declaring "nothing changed", and a late-landing
 *    change is still counted. Measured with the real tool from dist against a
 *    scripted backend; the BEFORE number is the old path simulated inline.
 */

import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { deflateSync } from 'node:zlib';

let verify;
let windows;
let windowsTool;
let geometry;
let ocr;
let pshost;
try {
  verify = await import('../dist/screen/verify.js');
  windows = await import('../dist/screen/windows.js');
  windowsTool = await import('../dist/tools/windows.js');
  geometry = await import('../dist/screen/windows-geometry.js');
  ocr = await import('../dist/screen/ocr.js');
  pshost = await import('../dist/screen/ps-host.js');
} catch (err) {
  console.error('No puedo importar desde ../dist. Ejecuta primero `npm run build`.');
  console.error(String(err));
  process.exit(1);
}

const { buildCompareScript, compareFrames, compareFramesMany, FrameBaseline } = verify;
const { createComputerTool } = await import('../dist/tools/computer.js');
const { captureScript, WindowsScreen } = windows;
const { isWithinVirtualBounds, toVirtualCoordinates } = geometry;

// --- Synthetic frames: grayscale PNG, so the fast in-process path is measured --
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function grayPng(width, height, paint) {
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x++) raw[row + 1 + x] = paint(x, y);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const WIDTH = 320;
const HEIGHT = 180;
const ROIS = [
  { x: 40, y: 50, radius: 24 },
  { x: 100, y: 50, radius: 24 },
  { x: 160, y: 50, radius: 24 },
  { x: 220, y: 50, radius: 24 },
  { x: 280, y: 50, radius: 24 },
];
const blocks = ROIS.map((r) => ({ x1: r.x - 6, x2: r.x + 6, y1: r.y - 9, y2: r.y + 9 }));

const before = grayPng(WIDTH, HEIGHT, () => 30);
const after = grayPng(WIDTH, HEIGHT, (x, y) => {
  for (const b of blocks) if (x >= b.x1 && x < b.x2 && y >= b.y1 && y < b.y2) return 220;
  return 30;
});

// --- 1) one diff per frame pair instead of one per ROI -----------------------
async function timeIt(fn) {
  const t0 = performance.now();
  const value = await fn();
  return { ms: performance.now() - t0, value };
}

let beforeInvocations = 0;
const beforeRun = await timeIt(async () => {
  const out = [];
  for (const roi of ROIS) {
    beforeInvocations += 1;
    // The old verifyBatch path: one compareFrames per action ROI.
    out.push(
      await compareFrames(before, after, { at: { x: roi.x, y: roi.y }, radius: roi.radius }),
    );
  }
  return out;
});

let afterInvocations = 0;
const afterRun = await timeIt(async () => {
  afterInvocations += 1;
  return compareFramesMany(before, after, ROIS);
});

// --- 2) compare-script build cost -------------------------------------------
function buildLoop(fn, iterations) {
  // Warm up so the first string allocation is not the whole measurement.
  for (let i = 0; i < 5; i++) fn();
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  return (performance.now() - t0) / iterations;
}

const ITER = 200;
const singleBuildMs = buildLoop(() => {
  for (const roi of ROIS) {
    buildCompareScript('a.jpg', 'b.jpg', { at: { x: roi.x, y: roi.y }, radius: roi.radius });
  }
}, ITER);
const multiBuildMs = buildLoop(() => {
  buildCompareScript('a.jpg', 'b.jpg', { ats: ROIS });
}, ITER);

// --- 3) screenSize cache -----------------------------------------------------
function jpegHeader(width, height) {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  b.writeUInt16BE(height, 9 - 2);
  b.writeUInt16BE(width, 11 - 2);
  return b;
}

const paSizeCalls = [];
const native = { width: 1920, height: 1080 };
const view = { width: 1280, height: 720 };
const fakeRunner = async (script) => {
  if (script.includes('PA_SIZE')) {
    paSizeCalls.push('PA_SIZE');
    return { stdout: `PA_SIZE ${native.width}x${native.height}\n`, stderr: '' };
  }
  const file = /\$bmp\.Save\('([^']+)'/.exec(script)?.[1];
  if (file) {
    writeFileSync(file, jpegHeader(view.width, view.height));
    const geometry = { ...view, nativeWidth: native.width, nativeHeight: native.height };
    return { stdout: `PA_CAPTURE ${JSON.stringify(geometry)}\n`, stderr: '' };
  }
  return { stdout: '', stderr: '' };
};

const screen = new WindowsScreen(fakeRunner);
// The click flow asks screenSize() before each capture; two captures follow.
const coldSize = await screen.screenSize();
await screen.screenshot();
const afterFirst = await screen.screenSize();
await screen.screenshot();
const afterSecond = await screen.screenSize();
await screen.dispose();

// --- 4) windows tool spawn count --------------------------------------------
// A fake runner answers the folded scripts instantly and counts how many
// PowerShell invocations each query would cost. Checked order matters: the list
// and UIA scripts also mention GetForegroundWindow because the probe is folded in.
const winScripts = [];
const winRunner = async (script) => {
  winScripts.push(script);
  if (script.includes('MainWindowTitle -replace')) {
    return { stdout: 'PA_FG 4321\nnotepad|4321|7001|Untitled - Notepad\n', stderr: '' };
  }
  if (script.includes('UIAutomationClient')) {
    return { stdout: 'FOUND|Untitled - Notepad|7001|96\nCOUNT|0\n', stderr: '' };
  }
  if (script.includes('GetForegroundWindow')) {
    return { stdout: 'PA_FG 4321\n', stderr: '' };
  }
  return { stdout: '', stderr: '' };
};
windowsTool.setWindowsShellRunner(winRunner);
winScripts.length = 0;
await windowsTool.listWindows();
const listSpawns = winScripts.length;
winScripts.length = 0;
await windowsTool.listControls();
const controlsNoMatchSpawns = winScripts.length;
winScripts.length = 0;
await windowsTool.listControls('notepad');
const controlsMatchSpawns = winScripts.length;
winScripts.length = 0;
await windowsTool.activateWindow('notepad');
const focusSpawns = winScripts.length;
windowsTool.setWindowsShellRunner(null);

// --- 5) FrameBaseline: reuse the last full frame as the next `before` --------
// BEFORE: every verified action captured a fresh `before` and an `after`
//         (2 captures per action). AFTER: the post-action frame is remembered
//         and the next action reuses it while it is fresh and from the same
//         geometry, so N actions need N + 1 captures and N - 1 reuses.
const ACTIONS = 5;
const baselineShot = (tag) => ({
  image: Buffer.from(`frame-${tag}`),
  mimeType: 'image/jpeg',
  width: WIDTH,
  height: HEIGHT,
  nativeWidth: native.width,
  nativeHeight: native.height,
});
const capturesBefore = ACTIONS * 2;
const baseline = new FrameBaseline();
let capturesAfter = 0;
let reuseHits = 0;
const BASE_NOW = 1_000_000;
for (let i = 0; i < ACTIONS; i++) {
  const now = BASE_NOW + i * 100;
  const reused = baseline.reuse({ nativeWidth: native.width, nativeHeight: native.height }, now);
  if (reused) reuseHits += 1;
  else capturesAfter += 1; // fresh `before`
  capturesAfter += 1; // post-action `after`, remembered below
  baseline.remember(baselineShot(i), now);
}
const staleMiss =
  baseline.reuse(
    { nativeWidth: native.width, nativeHeight: native.height },
    BASE_NOW + (ACTIONS - 1) * 100 + 501,
  ) === null;
const originBaseline = new FrameBaseline();
originBaseline.remember({ ...baselineShot('left'), originX: -1920, originY: 0 }, BASE_NOW);
const sameOriginReused =
  originBaseline.reuse(
    { nativeWidth: native.width, nativeHeight: native.height, originX: -1920, originY: 0 },
    BASE_NOW + 100,
  ) !== null;
originBaseline.remember({ ...baselineShot('left'), originX: -1920, originY: 0 }, BASE_NOW);
const otherOriginRejected =
  originBaseline.reuse(
    { nativeWidth: native.width, nativeHeight: native.height, originX: 0, originY: 0 },
    BASE_NOW + 100,
  ) === null;

// --- 6) VirtualBounds multi-monitor derivation -------------------------------
// The same desktop calls PA_SIZE/PA_CAPTURE; a left monitor makes the virtual
// origin negative, so the model's (100,50) is shifted instead of clamped.
const multiNative = { width: 3840, height: 1080, originX: -1920, originY: 0 };
const multiView = { width: 1280, height: 360 };
const multiRunner = async (script) => {
  if (script.includes('PA_SIZE')) {
    return {
      stdout:
        `PA_SIZE ${multiNative.width}x${multiNative.height}` +
        `@${multiNative.originX},${multiNative.originY}\n`,
      stderr: '',
    };
  }
  const file = /\$bmp\.Save\('([^']+)'/.exec(script)?.[1];
  if (file) {
    writeFileSync(file, jpegHeader(multiView.width, multiView.height));
    const capture = {
      ...multiView,
      nativeWidth: multiNative.width,
      nativeHeight: multiNative.height,
      originX: multiNative.originX,
      originY: multiNative.originY,
    };
    return { stdout: `PA_CAPTURE ${JSON.stringify(capture)}\n`, stderr: '' };
  }
  return { stdout: '', stderr: '' };
};
const multiScreen = new WindowsScreen(multiRunner);
const multiSize = await multiScreen.screenSize();
const multiShot = await multiScreen.screenshot();
await multiScreen.dispose();
const virtualBounds = {
  left: multiShot.originX ?? 0,
  top: multiShot.originY ?? 0,
  width: multiShot.nativeWidth,
  height: multiShot.nativeHeight,
};
const physical = toVirtualCoordinates(
  100,
  50,
  { width: multiShot.width, height: multiShot.height },
  virtualBounds,
);
const insideVirtual = isWithinVirtualBounds(physical.x, physical.y, virtualBounds);
const insidePrimaryOnly = isWithinVirtualBounds(physical.x, physical.y, {
  left: 0,
  top: 0,
  width: 1920,
  height: 1080,
});
const captureScriptUsesVirtual = /\[PaDesktop\]::(?:Virtual)?Bounds\(\)/.test(
  captureScript('bench-shot.jpg', 1280),
);

// --- report ------------------------------------------------------------------

// --- 7) OCR over the shared persistent host -----------------------------------
// BEFORE: each ocrImage paid its own cold powershell.exe. AFTER: the shared
// host answers all five reads with a single process start, and a dead host
// costs 3 failed starts and then the old cold path (no blind host retries).
const OCR_READS = 5;
const ocrImageFile = `${tmpdir()}/pa-ocr-bench.png`;
writeFileSync(ocrImageFile, before); // any real file; the runner never reads it
const ocrPayload = ocr.b64(
  JSON.stringify({ lines: [], text: '', language: 'es-ES', width: 1, height: 1 }),
);

const ocrColdScripts = [];
const ocrColdRunner = async (script) => {
  ocrColdScripts.push(script);
  return { stdout: `PAOCR!OK|${ocrPayload}\n`, stderr: '' };
};
ocr.setOcrPsRunnerForTests(ocrColdRunner);
for (let i = 0; i < OCR_READS; i++) await ocr.ocrImage(ocrImageFile);
const ocrBeforeProcesses = ocrColdScripts.length;

// Fake child speaking the host bootstrap's line protocol (same as the tests).
const fakeOcrChild = (behaviour) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    kill: () => undefined,
  });
  let buf = '';
  stdin.on('data', (d) => {
    buf += d.toString();
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      const sp = line.indexOf(' ');
      const id = line.slice(0, sp);
      const script = Buffer.from(line.slice(sp + 1), 'base64').toString('utf8');
      behaviour(script, id, (out) => stdout.write(out));
    }
  });
  return proc;
};

let ocrHostStarts = 0;
ocrColdScripts.length = 0;
const ocrHost = new pshost.PsHost({
  spawnHost: () => {
    ocrHostStarts += 1;
    return fakeOcrChild((script, id, reply) => {
      if (script.includes('HOSTREADY')) reply(`HOSTREADY\n\nHOSTDONE ${id} 0\n`);
      else reply(`PAOCR!OK|${ocrPayload}\n\nHOSTDONE ${id} 0\n`);
    });
  },
});
ocr.setOcrPsRunnerForTests(ocr.defaultOcrRunner({}, ocrHost, ocrColdRunner));
for (let i = 0; i < OCR_READS; i++) await ocr.ocrImage(ocrImageFile);
const ocrAfterColdSpawns = ocrColdScripts.length;
ocrHost.close();

let ocrDeadStarts = 0;
ocrColdScripts.length = 0;
const ocrDeadHost = new pshost.PsHost({
  spawnHost: () => {
    ocrDeadStarts += 1;
    throw new Error('no arranca');
  },
});
ocr.setOcrPsRunnerForTests(ocr.defaultOcrRunner({}, ocrDeadHost, ocrColdRunner));
for (let i = 0; i < OCR_READS; i++) await ocr.ocrImage(ocrImageFile);
const ocrDeadColdSpawns = ocrColdScripts.length;
ocr.setOcrPsRunnerForTests(null);

// A failed read (PAOCR!ERR) must NOT kill the shared host: the next read runs
// in the SAME process (before, 'exit 0' inside the ScriptBlock ended it).
let ocrErrStarts = 0;
const ocrErrHost = new pshost.PsHost({
  spawnHost: () => {
    ocrErrStarts += 1;
    let n = 0;
    return fakeOcrChild((script, id, reply) => {
      if (script.includes('HOSTREADY')) reply(`HOSTREADY\n\nHOSTDONE ${id} 0\n`);
      else {
        n += 1;
        if (n === 1) reply(`PAOCR!ERR|NO_ENGINE|eA==\n\nHOSTDONE ${id} 0\n`);
        else reply(`PAOCR!OK|${ocrPayload}\n\nHOSTDONE ${id} 0\n`);
      }
    });
  },
});
ocr.setOcrPsRunnerForTests(ocr.defaultOcrRunner({}, ocrErrHost, ocrColdRunner));
let ocrErrThenOk = false;
try {
  await ocr.ocrImage(ocrImageFile); // throws: NO_ENGINE is a reported error
} catch {
  const again = await ocr.ocrImage(ocrImageFile); // same host must answer
  ocrErrThenOk = again.width === 1 && ocrErrStarts === 1;
}
ocrErrHost.close();
ocr.setOcrPsRunnerForTests(null);

// --- 8) batch verification: adaptive settle ---------------------------------
// BEFORE the batch paid the whole PA_VERIFY_SETTLE_MS as one fixed sleep and
// compared once. AFTER it polls every ~60 ms and stops when the verdict is
// STABLE (same done+changed twice in a row): a batch whose animations land in
// 120-180 ms no longer pays the full budget, while "nothing changed" is still
// declared only after the full budget and a late-landing change is still
// counted. The old path is simulated inline for its wall-time number; the new
// path runs the real tool from dist against a scripted backend.
const BATCH_BUDGET = 600;
const INERT_BUDGET = 300;
const dormirMs = (ms) => new Promise((r) => setTimeout(r, ms));
// El sleep interno de la herramienta es unref'd (correcto en el daemon, que
// siempre tiene el loop ocupado); en un script suelto el loop se vaciaría y el
// temporizador no dispararía nunca. Este intervalo solo sostiene el proceso.
const keepAlive = setInterval(() => {}, 250);

const batchFrames = {
  inert: grayPng(WIDTH, HEIGHT, () => 30),
  changed: grayPng(WIDTH, HEIGHT, (x, y) => (x >= 160 && x < 176 && y >= 90 && y < 99 ? 220 : 30)),
};

function scriptedBackend(frames, counter) {
  let i = 0;
  return {
    screenshot: async () => {
      i += 1;
      counter.n = i;
      const image = frames[Math.min(i - 1, frames.length - 1)];
      return { image, mimeType: 'image/png', width: WIDTH, height: HEIGHT };
    },
    click: async () => {},
    move: async () => {},
    drag: async () => {},
    type: async () => {},
    key: async () => {},
    screenSize: async () => ({ width: WIDTH, height: HEIGHT }),
  };
}

// Mismo conjunto de campos que el makeConfig de test/computer-batch.test.ts: la
// herramienta toca más config que la verificación (kill switch, retry, timeouts).
const benchConfig = {
  webMaxCostEur: 0,
  voiceWake: { engine: 'whisper', owwModel: '', owwThreshold: 0.5 },
  provider: 'test',
  model: 'test',
  baseUrl: 'http://localhost',
  contextWindowTokens: 1_048_576,
  maxOutputTokens: 32_000,
  dailyBudgetEur: 0,
  toolTimeoutMs: 10_000,
  runTimeoutMs: 10_000,
  idleTimeoutMs: 10_000,
  screenshotMaxEdge: 1280,
  screenshotQuality: 80,
  verifyActions: true,
  verifySettleMs: BATCH_BUDGET,
  cron: [],
  retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
  maxToolCalls: 10,
  downloadCookiesBrowser: '',
  curlImpersonatePath: '',
  browserChannel: 'chrome',
};
const allowAllGate = () => ({ verdict: 'allow', reason: '' });
const loteDosTeclas = {
  action: 'batch',
  actions: [
    { action: 'key', key: 'a' },
    { action: 'key', key: 'b' },
  ],
};

// BEFORE (old code, simulated): fixed sleep + ONE capture + one verifyBatch.
const beforeCounter = { n: 0 };
const beforeBackend = scriptedBackend([batchFrames.inert, batchFrames.changed], beforeCounter);
const tBefore0 = performance.now();
await dormirMs(BATCH_BUDGET);
const beforeShotBench = await beforeBackend.screenshot();
const afterShotBench = await beforeBackend.screenshot();
await compareFramesMany(beforeShotBench.image, afterShotBench.image, []);
const beforeBatchMs = performance.now() - tBefore0;
const beforeBatchCaptures = beforeCounter.n;

// AFTER (real tool): fast-settling change exits early on a stable verdict.
const afterCounter = { n: 0 };
const toolFast = createComputerTool(
  benchConfig,
  scriptedBackend([batchFrames.inert, batchFrames.changed], afterCounter),
  allowAllGate,
);
const tAfter0 = performance.now();
await toolFast.execute('b1', loteDosTeclas);
const afterBatchMs = performance.now() - tAfter0;
const afterBatchCaptures = afterCounter.n;

// Inert screen: no early exit, "NO ha cambiado" only after the full budget.
const inertCounter = { n: 0 };
const toolInert = createComputerTool(
  { ...benchConfig, verifySettleMs: INERT_BUDGET },
  scriptedBackend([batchFrames.inert], inertCounter),
  allowAllGate,
);
const tInert0 = performance.now();
const inertResult = await toolInert.execute('b2', loteDosTeclas);
const inertBatchMs = performance.now() - tInert0;
const inertVerdict =
  (inertResult.content[0]?.text ?? '').match(/VERIFICACION:[^\n]*/)?.[0] ?? 'sin linea';

// Late-landing change: no stable signature until it lands, so it is counted.
const lateCounter = { n: 0 };
const toolLate = createComputerTool(
  benchConfig,
  scriptedBackend(
    [batchFrames.inert, batchFrames.inert, batchFrames.inert, batchFrames.changed],
    lateCounter,
  ),
  allowAllGate,
);
const lateResult = await toolLate.execute('b3', loteDosTeclas);
const lateCounted = /tenido efecto/.test(lateResult.content[0]?.text ?? '');
const lateCaptures = lateCounter.n;
clearInterval(keepAlive);

const rows = [
  {
    metric: 'compare invocations (5 ROIs, same frames)',
    before: String(beforeInvocations),
    after: String(afterInvocations),
  },
  {
    metric: 'diff wall time for the 5 actions (ms)',
    before: beforeRun.ms.toFixed(2),
    after: afterRun.ms.toFixed(2),
  },
  {
    metric: 'build 5 single scripts (us)',
    before: (singleBuildMs * 1000).toFixed(1),
    after: '—',
  },
  {
    metric: 'build 1 multi-ROI script (us)',
    before: '—',
    after: (multiBuildMs * 1000).toFixed(1),
  },
  {
    metric: 'PA_SIZE calls (cold + 2 captures)',
    before: '3',
    after: String(paSizeCalls.length),
  },
  {
    metric: 'windows list spawns',
    before: '2',
    after: String(listSpawns),
  },
  {
    metric: 'windows controls spawns (no match)',
    before: '3',
    after: String(controlsNoMatchSpawns),
  },
  {
    metric: 'windows controls spawns (match)',
    before: '4',
    after: String(controlsMatchSpawns),
  },
  {
    metric: 'windows focus spawns',
    before: '3',
    after: String(focusSpawns),
  },
  {
    metric: `captures for ${ACTIONS} verified actions`,
    before: String(capturesBefore),
    after: String(capturesAfter),
  },
  {
    metric: `FrameBaseline reuse hits (${ACTIONS} actions)`,
    before: '0',
    after: String(reuseHits),
  },
  {
    metric: 'virtual origin (click 100,50 on left monitor)',
    before: '0 (primary only)',
    after: `${physical.x},${physical.y}`,
  },
  {
    metric: `OCR processes for ${OCR_READS} reads (host alive)`,
    before: String(ocrBeforeProcesses),
    after: `${ocrHostStarts} host + ${ocrAfterColdSpawns} cold`,
  },
  {
    metric: `OCR cold spawns, dead host (${OCR_READS} reads)`,
    before: String(ocrBeforeProcesses),
    after: `${ocrDeadColdSpawns} (host off after ${ocrDeadStarts} tries)`,
  },
  {
    metric: 'OCR read after an ERR, same host alive',
    before: 'host killed (exit 0)',
    after: String(ocrErrThenOk),
  },
  {
    metric: `batch verify wall time, fast-settling change (ms, budget ${BATCH_BUDGET})`,
    before: String(Math.round(beforeBatchMs)),
    after: String(Math.round(afterBatchMs)),
  },
  {
    metric: 'batch verify captures until verdict (fast change)',
    before: String(beforeBatchCaptures),
    after: String(afterBatchCaptures),
  },
  {
    metric: `batch verify: inert screen still waits the full ${INERT_BUDGET} ms`,
    before: 'yes (fixed sleep)',
    after: `${Math.round(inertBatchMs)} ms, verdict="${inertVerdict}"`,
  },
  {
    metric: 'batch verify: late-landing change still counted',
    before: 'yes (single late capture)',
    after: `${lateCounted} (${lateCaptures} captures)`,
  },
];

console.log('\nComputer Use bench (imported from dist)\n');
console.table(rows);
console.log(
  `ROIs: ${ROIS.length} | localRatios: ${afterRun.value.localRatios
    .map((v) => v.toFixed(3))
    .join(', ')}`,
);
console.log(
  `screenSize: ${coldSize.width}x${coldSize.height}, then ` +
    `${afterFirst.width}x${afterFirst.height}, ${afterSecond.width}x${afterSecond.height}`,
);
console.log(
  `FrameBaseline: ${capturesBefore} -> ${capturesAfter} captures for ${ACTIONS} actions, ` +
    `${reuseHits} reuse(s); stale rejected=${staleMiss}, ` +
    `same origin reused=${sameOriginReused}, other origin rejected=${otherOriginRejected}.`,
);
console.log(
  `VirtualBounds: ${multiSize.width}x${multiSize.height}@${multiSize.originX},${multiSize.originY} ` +
    `(capture origin ${multiShot.originX},${multiShot.originY}); click 100,50 -> ` +
    `${physical.x},${physical.y} inside virtual=${insideVirtual}, ` +
    `inside primary-only=${insidePrimaryOnly}; capture script uses virtual bounds=${captureScriptUsesVirtual}.`,
);
console.log(
  `OCR: ${ocrBeforeProcesses} cold powershell.exe -> ${ocrHostStarts} host start + ` +
    `${ocrAfterColdSpawns} cold for ${OCR_READS} reads; dead host: ${ocrDeadStarts} tries, ` +
    `then ${ocrDeadColdSpawns} cold (old path, no blind host retries).`,
);
console.log('\nReference: before = 5 cold diffs / after = 1 diff for the whole batch.');
