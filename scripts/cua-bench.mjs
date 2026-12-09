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
 */

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

let verify;
let windows;
let windowsTool;
try {
  verify = await import('../dist/screen/verify.js');
  windows = await import('../dist/screen/windows.js');
  windowsTool = await import('../dist/tools/windows.js');
} catch (err) {
  console.error('No puedo importar desde ../dist. Ejecuta primero `npm run build`.');
  console.error(String(err));
  process.exit(1);
}

const { buildCompareScript, compareFrames, compareFramesMany } = verify;
const { WindowsScreen } = windows;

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

// --- report ------------------------------------------------------------------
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
console.log('\nReference: before = 5 cold diffs / after = 1 diff for the whole batch.');
