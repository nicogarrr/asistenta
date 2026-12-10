import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inflateSync } from 'node:zlib';
import { log } from '../log.js';
import { PsHostLost, PsHostUnavailable, PsScriptError, sharedPsHost } from './ps-host.js';
import { psString } from './ps-string.js';
import { clipRegion, type Region, scaleRegion } from './regions.js';
import { powerShellError, type WindowsScreen } from './windows.js';

const execFileAsync = promisify(execFile);

/** One PowerShell invocation: a script in, stdout/stderr out. Injectable for tests. */
export type PowerShellRunner = (
  script: string,
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

/**
 * A script failure that still carries the PowerShell error text in `stderr`, so
 * the refusal/`firstRealLine` parsing below works the same for the persistent
 * host as it did for a cold `powershell.exe`.
 */
class HostScriptError extends Error {
  readonly stderr: string;
  readonly code: number;
  readonly killed: boolean;
  constructor(text: string, options: { killed?: boolean } = {}) {
    super(text || 'PowerShell falló');
    this.stderr = text;
    this.code = 1;
    this.killed = options.killed ?? false;
  }
}

async function execPowerShell(
  script: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: timeoutMs },
  );
  return { stdout, stderr };
}

/**
 * Default runner for diff and crop: the shared persistent PowerShell host, with
 * the old cold `powershell.exe` path as the fallback when the host is disabled
 * (`PA_PS_HOST=0`) or cannot start. Script errors keep their text so callers can
 * map them to the same refusal sentences as before.
 */
export function defaultPowerShellRunner(env: NodeJS.ProcessEnv = process.env): PowerShellRunner {
  return async (script, timeoutMs) => {
    if (env.PA_PS_HOST !== '0') {
      try {
        return await sharedPsHost().run(script);
      } catch (err) {
        if (err instanceof PsScriptError) throw new HostScriptError(err.errorText);
        if (err instanceof PsHostLost) {
          throw new HostScriptError(err.cut ? '' : err.message, { killed: err.cut });
        }
        if (!(err instanceof PsHostUnavailable)) throw err;
        // Host unavailable: the script never reached it, fall through.
      }
    }
    return execPowerShell(script, timeoutMs);
  };
}

/** Marker the compare script puts on its one line of output. See `buildCompareScript`. */
const RESULT_PREFIX = 'PA1';
/** Marker every deliberate refusal inside the PowerShell script starts with. */
const REFUSAL_PREFIX = 'pa-frame';
/** Timeout for one diff script (ms). */
const COMPARE_TIMEOUT_MS = 20_000;

/**
 * Did that action actually do anything?
 *
 * This exists because of the single most expensive failure in GUI work: the agent
 * clicks, sees no signal that it failed, and clicks again. Measured across
 * benchmark suites, ineffective or repeated actions account for the large majority
 * of failed runs, and "assume the action succeeded" is its own documented category.
 *
 * The check is deliberately free. Asking the model whether its action worked costs
 * a call, tends to answer yes, and — in the one ablation worth remembering — a model
 * trained only on successful trajectories gets *worse* at verification, because it
 * becomes more confident in actions that were sometimes wrong. A pixel diff cannot
 * be talked into agreeing with you.
 *
 * Three outcomes, which need different recoveries and must not be collapsed into one:
 *
 *   no change at all      -> the click missed or the control is inert
 *   change near the point -> the action plausibly landed; go on
 *   change elsewhere only -> a neighbouring control responded, or something behind
 *                            the window did
 *
 * The diff runs in PowerShell with System.Drawing rather than in Node because that
 * is what already decodes the JPEG in `WindowsScreen`: adding a native image
 * dependency to answer this question would cost more than the question. Keeping it
 * is defensible because that path was measured, not assumed: it decoded all 221
 * frames the live daemon had captured and answered in 1.4s. What was not defensible
 * was trusting it with an unvalidated buffer and then paraphrasing whatever it
 * complained about, which is where the "out of memory" came from.
 */
export interface FrameDiff {
  /** Nothing perceptibly changed anywhere. */
  changed: boolean;
  /** Fraction of pixels that differ, 0-1. */
  ratio: number;
  /** Fraction differing inside a box around the action point, 0-1. */
  localRatio: number;
  /** True when the biggest local cluster is somewhere else entirely. */
  movedAway: boolean;
  /** One line the model can act on. */
  verdict: string;
  /**
   * Set when no comparison was actually performed. The verdict then says the answer is
   * unknown rather than that nothing changed, and callers that can retry should.
   */
  failed?: boolean;
}

/** Result of one diff pass covering several ROIs on the same frame pair. */
export interface MultiDiff {
  changed: boolean;
  ratio: number;
  centroidX: number;
  centroidY: number;
  /** localRatio for each ROI, in the same order the ROIs were given. */
  localRatios: number[];
  /** Set when no comparison was performed; `reason` says why. */
  failed?: boolean;
  reason?: string;
}

export interface CompareOptions {
  /** Where the action happened, in the same pixel space as the frames. */
  at?: { x: number; y: number };
  /** Half-width of the region around the action point, in pixels. */
  radius?: number;
  /** Downscaled comparison size. Small on purpose: a hash, not a picture. */
  width?: number;
  height?: number;
  /**
   * Several regions of interest for ONE frame pair. When present the compare
   * script computes every local ratio in a single pass and `at`/`radius` are
   * ignored. `verifyBatch` uses this so a batch of actions costs one diff, not
   * one per action.
   */
  ats?: MultiRoi[];
}

/** One region of interest for `compareFramesMany`: point plus half-width. */
export interface MultiRoi {
  x: number;
  y: number;
  radius?: number;
}

/** Compact the two frames and return the numbers. Never throws on a failed capture. */
export async function compareFrames(
  before: Buffer,
  after: Buffer,
  options: CompareOptions = {},
): Promise<FrameDiff> {
  // Checked here, in Node, before anything is written. The decoder is a separate
  // process and its only complaint about a frame with no image in it is
  // "insufficient memory", so an unusable frame used to arrive at it unannounced and
  // come back as a lie: "the screen did not change" for a comparison that never ran.
  const problem =
    frameProblem('captura anterior', before) ?? frameProblem('captura posterior', after);
  if (problem) {
    log.warn('frame compare skipped: the frame is not an image', {
      problem,
      beforeBytes: before.length,
      afterBytes: after.length,
      beforeHead: headBytes(before),
      afterHead: headBytes(after),
    });
    return notCompared(problem);
  }

  // Fast in-process Node.js perceptual diff (exact buffer equality, native PNG, or
  // baseline JPEG Y-DC luma grid). Avoids spawning a cold powershell.exe process on
  // every mutating computer action while preserving full System.Drawing fallback.
  const fast = compareFramesFast(before, after, options);
  if (fast) return fast;

  const dir = mkdtempSync(join(tmpdir(), 'pa-diff-'));
  const a = join(dir, 'a.jpg');
  const b = join(dir, 'b.jpg');
  try {
    writeFileSync(a, before);
    writeFileSync(b, after);
    // The two frames travel to the decoder as paths, and something else on this
    // machine (%TEMP% is scanned the moment a file appears there) can leave a file
    // whose bytes are not all there yet. Comparing the written length against the
    // buffer catches that before a PowerShell process is spent on it, and names it.
    const writtenA = statSync(a).size;
    const writtenB = statSync(b).size;
    if (writtenA !== before.length || writtenB !== after.length) {
      const problem2 = `no pude escribir las capturas en disco: esperaba ${before.length}/${after.length} bytes y hay ${writtenA}/${writtenB}. Otro proceso esta tocando %TEMP% en este momento.`;
      log.warn('frame compare skipped: the frames did not land intact', {
        problem: problem2,
        beforeBytes: before.length,
        afterBytes: after.length,
        writtenA,
        writtenB,
      });
      return notCompared(problem2);
    }
    return await compareFiles(a, b, options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * ONE comparison for several ROIs on the same (before, after) frame pair.
 *
 * This is the batch fast path: `verifyBatch` used to re-run the whole diff for
 * every action's ROI, decoding the same two frames N times. Here the frames are
 * decoded once and one pass collects the global ratio/centroid plus each ROI's
 * local ratio. Never throws on a bad frame: `failed` says the answer is unknown.
 */
export async function compareFramesMany(
  before: Buffer,
  after: Buffer,
  ats: MultiRoi[],
  options: Pick<CompareOptions, 'width' | 'height'> = {},
): Promise<MultiDiff> {
  const problem =
    frameProblem('captura anterior', before) ?? frameProblem('captura posterior', after);
  if (problem) {
    log.warn('multi frame compare skipped: the frame is not an image', {
      problem,
      beforeBytes: before.length,
      afterBytes: after.length,
      rois: ats.length,
    });
    return multiNotCompared(problem, ats.length);
  }

  const fast = compareFramesManyFast(before, after, ats, options);
  if (fast) return fast;

  const dir = mkdtempSync(join(tmpdir(), 'pa-diff-'));
  const a = join(dir, 'a.jpg');
  const b = join(dir, 'b.jpg');
  try {
    writeFileSync(a, before);
    writeFileSync(b, after);
    const writtenA = statSync(a).size;
    const writtenB = statSync(b).size;
    if (writtenA !== before.length || writtenB !== after.length) {
      const problem2 = `no pude escribir las capturas en disco: esperaba ${before.length}/${after.length} bytes y hay ${writtenA}/${writtenB}. Otro proceso esta tocando %TEMP% en este momento.`;
      log.warn('multi frame compare skipped: the frames did not land intact', {
        problem: problem2,
        beforeBytes: before.length,
        afterBytes: after.length,
        writtenA,
        writtenB,
      });
      return multiNotCompared(problem2, ats.length);
    }
    return await compareFilesManyPowerShell(a, b, ats, options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface LumaGrid {
  width: number;
  height: number;
  srcWidth: number;
  srcHeight: number;
  luma: Uint8Array;
}

/**
 * Fast in-process Node.js perceptual comparison for identical frames, PNGs, and
 * baseline JPEGs. Returns `null` when a frame requires the PowerShell/System.Drawing
 * fallback (e.g. progressive JPEG, interlaced PNG, GIF/TIFF, or mismatched dimensions).
 */
export function compareFramesFast(
  before: Buffer,
  after: Buffer,
  options: CompareOptions = {},
): FrameDiff | null {
  if (frameProblem('captura anterior', before) || frameProblem('captura posterior', after)) {
    return null;
  }
  if (before.equals(after)) {
    return verdict(0, 0, -1, -1, options.at);
  }
  const targetW = clamp(options.width ?? 320, 32, 1920);
  const gridA = decodeLumaFast(before, targetW);
  if (!gridA) return null;
  const gridB = decodeLumaFast(after, targetW);
  if (!gridB) return null;
  if (gridA.width !== gridB.width || gridA.height !== gridB.height) return null;
  return diffLumaGrids(gridA, gridB, options);
}

/**
 * Fast in-process Node.js perceptual comparison for several ROIs over ONE frame
 * pair. Same decoders as `compareFramesFast`, but the diff pass runs once and
 * counts every ROI in that pass. Returns `null` when PowerShell is needed.
 */
export function compareFramesManyFast(
  before: Buffer,
  after: Buffer,
  ats: MultiRoi[],
  options: Pick<CompareOptions, 'width' | 'height'> = {},
): MultiDiff | null {
  if (frameProblem('captura anterior', before) || frameProblem('captura posterior', after)) {
    return null;
  }
  if (before.equals(after)) {
    return {
      changed: false,
      ratio: 0,
      centroidX: -1,
      centroidY: -1,
      localRatios: ats.map(() => 0),
    };
  }
  const targetW = clamp(options.width ?? 320, 32, 1920);
  const gridA = decodeLumaFast(before, targetW);
  if (!gridA) return null;
  const gridB = decodeLumaFast(after, targetW);
  if (!gridB) return null;
  if (gridA.width !== gridB.width || gridA.height !== gridB.height) return null;
  return diffLumaGridsMany(gridA, gridB, ats);
}

function decodeLumaFast(buf: Buffer, targetLong: number): LumaGrid | null {
  if (isPng(buf)) return decodePngLuma(buf, targetLong);
  if (isJpeg(buf)) return decodeJpegDcLuma(buf);
  return null;
}

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePngLuma(buf: Buffer, targetLong: number): LumaGrid | null {
  try {
    let off = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let palette: Buffer | null = null;
    const idats: Buffer[] = [];
    while (off + 12 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.subarray(off + 4, off + 8).toString('latin1');
      if (off + 12 + len > buf.length) return null;
      const data = buf.subarray(off + 8, off + 8 + len);
      if (type === 'IHDR') {
        if (len < 13) return null;
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        bitDepth = data[8] ?? 0;
        colorType = data[9] ?? 0;
        const compression = data[10] ?? 0;
        const filter = data[11] ?? 0;
        interlace = data[12] ?? 0;
        if (
          width <= 0 ||
          height <= 0 ||
          width > 16384 ||
          height > 16384 ||
          bitDepth !== 8 ||
          compression !== 0 ||
          filter !== 0 ||
          interlace !== 0
        ) {
          return null;
        }
      } else if (type === 'PLTE') {
        palette = data;
      } else if (type === 'IDAT') {
        idats.push(data);
      } else if (type === 'IEND') {
        break;
      }
      off += 12 + len;
    }
    if (width === 0 || height === 0 || idats.length === 0) return null;
    const bpp =
      colorType === 0
        ? 1
        : colorType === 2
          ? 3
          : colorType === 3
            ? 1
            : colorType === 4
              ? 2
              : colorType === 6
                ? 4
                : 0;
    if (bpp === 0 || (colorType === 3 && !palette)) return null;
    const stride = width * bpp;
    const inflated = inflateSync(Buffer.concat(idats));
    if (inflated.length < height * (stride + 1)) return null;

    const raw = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++) {
      const filterType = inflated[y * (stride + 1)] ?? 0;
      const srcOff = y * (stride + 1) + 1;
      const rowOff = y * stride;
      const prevOff = (y - 1) * stride;
      for (let x = 0; x < stride; x++) {
        const val = inflated[srcOff + x] ?? 0;
        const a = x >= bpp ? (raw[rowOff + x - bpp] ?? 0) : 0;
        const b = y > 0 ? (raw[prevOff + x] ?? 0) : 0;
        const c = x >= bpp && y > 0 ? (raw[prevOff + x - bpp] ?? 0) : 0;
        let recon = val;
        if (filterType === 1) recon = (val + a) & 0xff;
        else if (filterType === 2) recon = (val + b) & 0xff;
        else if (filterType === 3) recon = (val + ((a + b) >> 1)) & 0xff;
        else if (filterType === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
        else if (filterType !== 0) return null;
        raw[rowOff + x] = recon;
      }
    }

    const long = Math.max(width, height);
    const scale = targetLong / long;
    const outW = Math.max(16, Math.round(width * scale));
    const outH = Math.max(16, Math.round(height * scale));
    const luma = new Uint8Array(outW * outH);
    const pixelLuma = (px: number, py: number): number => {
      const idx = py * stride + px * bpp;
      if (colorType === 0 || colorType === 4) return raw[idx] ?? 0;
      if (colorType === 3 && palette) {
        const pi = (raw[idx] ?? 0) * 3;
        const r = palette[pi] ?? 0;
        const g = palette[pi + 1] ?? 0;
        const b = palette[pi + 2] ?? 0;
        return Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b));
      }
      const r = raw[idx] ?? 0;
      const g = raw[idx + 1] ?? 0;
      const b = raw[idx + 2] ?? 0;
      return Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b));
    };

    for (let oy = 0; oy < outH; oy++) {
      const y0 = Math.floor((oy * height) / outH);
      const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((oy + 1) * height) / outH)));
      for (let ox = 0; ox < outW; ox++) {
        const x0 = Math.floor((ox * width) / outW);
        const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((ox + 1) * width) / outW)));
        let sum = 0;
        let count = 0;
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            sum += pixelLuma(px, py);
            count++;
          }
        }
        luma[oy * outW + ox] = count > 0 ? Math.round(sum / count) : 0;
      }
    }
    return { width: outW, height: outH, srcWidth: width, srcHeight: height, luma };
  } catch {
    return null;
  }
}

interface HuffTable {
  minCode: Int32Array;
  maxCode: Int32Array;
  valPtr: Int32Array;
  values: Uint8Array;
}

function buildHuffTable(counts: Uint8Array, values: Uint8Array): HuffTable {
  const minCode = new Int32Array(17);
  const maxCode = new Int32Array(17).fill(-1);
  const valPtr = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    const count = counts[len - 1] ?? 0;
    if (count > 0) {
      valPtr[len] = k;
      minCode[len] = code;
      code += count;
      maxCode[len] = code - 1;
      k += count;
    }
    code <<= 1;
  }
  return { minCode, maxCode, valPtr, values };
}

/**
 * Decode baseline DCT JPEG (SOF0) into its exact 1/8-scale luminance (Y-DC) grid.
 * Each 8x8 luminance block's DC coefficient directly equals `8 * (meanLuma - 128)`,
 * yielding a deterministic spatial luma grid in <1ms without external dependencies.
 */
function decodeJpegDcLuma(buf: Buffer): LumaGrid | null {
  try {
    if (buf.length < 20 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    const quantDc = new Int32Array(4).fill(-1);
    const dcTables: Array<HuffTable | null> = [null, null, null, null];
    const acTables: Array<HuffTable | null> = [null, null, null, null];
    let width = 0;
    let height = 0;
    let restartInterval = 0;
    const components: Array<{ id: number; h: number; v: number; q: number }> = [];
    let scanOffset = -1;
    const scanComps: Array<{ compIndex: number; dcId: number; acId: number }> = [];

    let at = 2;
    while (at + 4 <= buf.length) {
      if (buf[at++] !== 0xff) return null;
      while (at < buf.length && buf[at] === 0xff) at++;
      const marker = buf[at++];
      if (marker === undefined || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (at + 2 > buf.length) return null;
      const segLen = buf.readUInt16BE(at);
      if (segLen < 2 || at + segLen > buf.length) return null;
      const segStart = at + 2;
      const segEnd = at + segLen;

      if (marker === 0xdb) {
        // DQT
        let p = segStart;
        while (p < segEnd) {
          const info = buf[p++] ?? 0;
          const prec = info >> 4;
          const id = info & 0x0f;
          if (id > 3) return null;
          if (prec === 0) {
            if (p + 64 > segEnd) return null;
            quantDc[id] = buf[p] ?? 1;
            p += 64;
          } else {
            if (p + 128 > segEnd) return null;
            quantDc[id] = buf.readUInt16BE(p);
            p += 128;
          }
        }
      } else if (marker === 0xc4) {
        // DHT
        let p = segStart;
        while (p < segEnd) {
          const info = buf[p++] ?? 0;
          const cls = info >> 4;
          const id = info & 0x0f;
          if (id > 3 || (cls !== 0 && cls !== 1) || p + 16 > segEnd) return null;
          const counts = buf.subarray(p, p + 16);
          p += 16;
          let total = 0;
          for (let i = 0; i < 16; i++) total += counts[i] ?? 0;
          if (p + total > segEnd) return null;
          const vals = buf.subarray(p, p + total);
          p += total;
          const table = buildHuffTable(counts, vals);
          if (cls === 0) dcTables[id] = table;
          else acTables[id] = table;
        }
      } else if (marker === 0xc0) {
        // SOF0 baseline DCT only
        const precision = buf[segStart] ?? 0;
        if (precision !== 8) return null;
        height = buf.readUInt16BE(segStart + 1);
        width = buf.readUInt16BE(segStart + 3);
        const nf = buf[segStart + 5] ?? 0;
        if (width <= 0 || height <= 0 || nf < 1 || nf > 4) return null;
        components.length = 0;
        for (let i = 0; i < nf; i++) {
          const base = segStart + 6 + i * 3;
          const id = buf[base] ?? 0;
          const hv = buf[base + 1] ?? 0;
          const q = buf[base + 2] ?? 0;
          const h = hv >> 4;
          const v = hv & 0x0f;
          if (h < 1 || h > 4 || v < 1 || v > 4 || q > 3) return null;
          components.push({ id, h, v, q });
        }
      } else if (marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
        // Progressive / arithmetic / lossless: fall back to System.Drawing
        return null;
      } else if (marker === 0xdd) {
        restartInterval = buf.readUInt16BE(segStart);
      } else if (marker === 0xda) {
        // SOS
        const ns = buf[segStart] ?? 0;
        if (ns < 1 || ns !== components.length) return null;
        scanComps.length = 0;
        for (let i = 0; i < ns; i++) {
          const cid = buf[segStart + 1 + i * 2] ?? 0;
          const tdta = buf[segStart + 2 + i * 2] ?? 0;
          const compIndex = components.findIndex((c) => c.id === cid);
          if (compIndex < 0) return null;
          scanComps.push({ compIndex, dcId: tdta >> 4, acId: tdta & 0x0f });
        }
        scanOffset = segEnd;
        break;
      }
      at = segEnd;
    }

    if (width === 0 || height === 0 || scanOffset < 0 || components.length === 0) return null;
    const yComp = components[0];
    if (!yComp) return null;
    const yQuant = quantDc[yComp.q] ?? -1;
    if (yQuant <= 0) return null;
    for (const sc of scanComps) {
      if (!dcTables[sc.dcId] || !acTables[sc.acId]) return null;
    }

    let maxH = 1;
    let maxV = 1;
    for (const c of components) {
      if (c.h > maxH) maxH = c.h;
      if (c.v > maxV) maxV = c.v;
    }
    const mcuW = maxH * 8;
    const mcuH = maxV * 8;
    const mcuCols = Math.ceil(width / mcuW);
    const mcuRows = Math.ceil(height / mcuH);
    const gridW = mcuCols * yComp.h;
    const gridH = mcuRows * yComp.v;
    if (gridW < 4 || gridH < 4 || gridW * gridH > 1_000_000) return null;
    const luma = new Uint8Array(gridW * gridH);

    // Entropy bit reader with JPEG 0xFF00 stuffing support.
    let bytePos = scanOffset;
    let bitBuf = 0;
    let bitCount = 0;
    let eof = false;

    const nextByte = (): number => {
      if (bytePos >= buf.length) {
        eof = true;
        return 0;
      }
      const b = buf[bytePos++] ?? 0;
      if (b === 0xff) {
        if (bytePos >= buf.length) {
          eof = true;
          return 0;
        }
        const next = buf[bytePos] ?? 0;
        if (next === 0x00) {
          bytePos++;
          return 0xff;
        }
        // Encountered marker (EOI or RST)
        eof = true;
        return 0;
      }
      return b;
    };

    const readBit = (): number => {
      if (bitCount === 0) {
        bitBuf = nextByte();
        bitCount = 8;
      }
      bitCount--;
      return (bitBuf >> bitCount) & 1;
    };

    const readBits = (n: number): number => {
      let v = 0;
      for (let i = 0; i < n; i++) v = (v << 1) | readBit();
      return v;
    };

    const decodeSymbol = (t: HuffTable): number => {
      let code = 0;
      for (let len = 1; len <= 16; len++) {
        code = (code << 1) | readBit();
        const max = t.maxCode[len] ?? -1;
        if (code <= max) {
          const idx = (t.valPtr[len] ?? 0) + (code - (t.minCode[len] ?? 0));
          return t.values[idx] ?? -1;
        }
      }
      return -1;
    };

    const extend = (v: number, s: number): number =>
      s === 0 ? 0 : v < 1 << (s - 1) ? v - ((1 << s) - 1) : v;

    const pred = new Int32Array(components.length);
    let mcuDone = 0;

    for (let my = 0; my < mcuRows; my++) {
      for (let mx = 0; mx < mcuCols; mx++) {
        if (restartInterval > 0 && mcuDone > 0 && mcuDone % restartInterval === 0) {
          // Align to restart marker 0xFF 0xD0..0xD7
          bitCount = 0;
          bitBuf = 0;
          eof = false;
          while (bytePos < buf.length && buf[bytePos] !== 0xff) bytePos++;
          while (bytePos < buf.length && buf[bytePos] === 0xff) bytePos++;
          if (bytePos < buf.length) bytePos++;
          pred.fill(0);
        }
        for (const sc of scanComps) {
          const comp = components[sc.compIndex];
          const dcTab = dcTables[sc.dcId];
          const acTab = acTables[sc.acId];
          if (!comp || !dcTab || !acTab) return null;
          for (let by = 0; by < comp.v; by++) {
            for (let bx = 0; bx < comp.h; bx++) {
              const s = decodeSymbol(dcTab);
              if (s < 0 || s > 15 || eof) return null;
              const diff = extend(readBits(s), s);
              const nextDc = (pred[sc.compIndex] ?? 0) + diff;
              pred[sc.compIndex] = nextDc;

              if (sc.compIndex === 0) {
                const gx = mx * yComp.h + bx;
                const gy = my * yComp.v + by;
                const val = clamp(Math.round(128 + (nextDc * yQuant) / 8), 0, 255);
                luma[gy * gridW + gx] = val;
              }

              // Skip 63 AC coefficients
              let k = 1;
              while (k < 64) {
                const rs = decodeSymbol(acTab);
                if (rs < 0 || eof) return null;
                if (rs === 0) break; // EOB
                const run = rs >> 4;
                const size = rs & 0x0f;
                if (size === 0) {
                  if (run === 15) {
                    k += 16; // ZRL
                    continue;
                  }
                  break;
                }
                k += run;
                if (k >= 64) return null;
                readBits(size);
                k++;
              }
            }
          }
        }
        mcuDone++;
      }
    }

    return { width: gridW, height: gridH, srcWidth: width, srcHeight: height, luma };
  } catch {
    return null;
  }
}

function diffLumaGrids(a: LumaGrid, b: LumaGrid, options: CompareOptions): FrameDiff {
  const W = a.width;
  const H = a.height;
  const at = options.at;
  const radius = clamp(options.radius ?? 40, 4, 400);
  const scaleX = W / Math.max(1, a.srcWidth);
  const scaleY = H / Math.max(1, a.srcHeight);

  let roiX1 = 0;
  let roiY1 = 0;
  let roiX2 = -1;
  let roiY2 = -1;
  let roiArea = 1;
  if (at) {
    const roiX = Math.round(at.x * scaleX);
    const roiY = Math.round(at.y * scaleY);
    const roiR = Math.max(2, Math.round(radius * Math.max(scaleX, scaleY)));
    roiX1 = Math.max(0, roiX - roiR);
    roiY1 = Math.max(0, roiY - roiR);
    roiX2 = Math.min(W - 1, roiX + roiR);
    roiY2 = Math.min(H - 1, roiY + roiR);
    roiArea = Math.max(1, (roiX2 - roiX1 + 1) * (roiY2 - roiY1 + 1));
  }

  const tol = 12;
  const flags = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (Math.abs((a.luma[i] ?? 0) - (b.luma[i] ?? 0)) > tol) flags[i] = 1;
  }

  let clustered = 0;
  let local = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (flags[i] === 0) continue;
      const touching =
        (x > 0 && flags[i - 1] === 1) ||
        (x < W - 1 && flags[i + 1] === 1) ||
        (y > 0 && flags[i - W] === 1) ||
        (y < H - 1 && flags[i + W] === 1);
      if (!touching) continue;
      clustered++;
      if (at && x >= roiX1 && x <= roiX2 && y >= roiY1 && y <= roiY2) local++;
      sumX += x;
      sumY += y;
    }
  }
  const total = W * H;
  const ratio = clustered / total;
  const localRatio = local / roiArea;
  const cx = clustered > 0 ? Math.trunc(sumX / clustered) : -1;
  const cy = clustered > 0 ? Math.trunc(sumY / clustered) : -1;
  return verdict(ratio, localRatio, cx, cy, at);
}

/** The same grid diff as `diffLumaGrids`, but counts every ROI in one pass. */
function diffLumaGridsMany(a: LumaGrid, b: LumaGrid, ats: MultiRoi[]): MultiDiff {
  const W = a.width;
  const H = a.height;
  const scaleX = W / Math.max(1, a.srcWidth);
  const scaleY = H / Math.max(1, a.srcHeight);
  const total = W * H;

  const rects = ats.map((roi) => {
    const radius = clamp(roi.radius ?? 40, 4, 400);
    const roiX = Math.round(roi.x * scaleX);
    const roiY = Math.round(roi.y * scaleY);
    const roiR = Math.max(2, Math.round(radius * Math.max(scaleX, scaleY)));
    const x1 = Math.max(0, roiX - roiR);
    const y1 = Math.max(0, roiY - roiR);
    const x2 = Math.min(W - 1, roiX + roiR);
    const y2 = Math.min(H - 1, roiY + roiR);
    return { x1, y1, x2, y2, area: Math.max(1, (x2 - x1 + 1) * (y2 - y1 + 1)) };
  });
  const localCounts = ats.map(() => 0);

  const tol = 12;
  const flags = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (Math.abs((a.luma[i] ?? 0) - (b.luma[i] ?? 0)) > tol) flags[i] = 1;
  }

  let clustered = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (flags[i] === 0) continue;
      const touching =
        (x > 0 && flags[i - 1] === 1) ||
        (x < W - 1 && flags[i + 1] === 1) ||
        (y > 0 && flags[i - W] === 1) ||
        (y < H - 1 && flags[i + W] === 1);
      if (!touching) continue;
      clustered++;
      sumX += x;
      sumY += y;
      for (let k = 0; k < rects.length; k++) {
        const r = rects[k];
        if (!r) continue;
        if (x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2) {
          localCounts[k] = (localCounts[k] ?? 0) + 1;
        }
      }
    }
  }
  return {
    changed: clustered / total >= 0.0006,
    ratio: clustered / total,
    centroidX: clustered > 0 ? Math.trunc(sumX / clustered) : -1,
    centroidY: clustered > 0 ? Math.trunc(sumY / clustered) : -1,
    localRatios: localCounts.map((n, k) => n / (rects[k]?.area ?? 1)),
  };
}

/** Why this buffer cannot be compared, in one Spanish sentence, or null if it can. */
function frameProblem(label: string, buf: Buffer): string | null {
  if (buf.length === 0) {
    return `la ${label} llego vacia (0 bytes): el backend no devolvio ninguna imagen`;
  }
  // Only the signature is checked here, never the whole file: the decoder is better at
  // this than we are, and it is a separate process that used to answer "insufficient
  // memory" for anything it did not recognise. What is NOT its job is telling us it
  // could not even tell what the bytes are.
  //
  // Several signatures, not just JPEG: `Screenshot.mimeType` is a string and Playwright
  // and a browser screenshot both hand over PNG, which System.Drawing decodes perfectly.
  // Refusing those would have been a regression dressed up as a fix.
  const known = FORMATS.some(
    (magic) => buf.length >= magic.length && buf.subarray(0, magic.length).equals(magic),
  );
  if (!known) {
    return `la ${label} no es una imagen reconocible (${buf.length} bytes, empieza por ${headBytes(buf)}): no tiene la firma de ningun formato de imagen`;
  }
  // A JPEG that stops before its end marker was written incompletely. Comparing it
  // anyway would produce a diff of a half-picture, which is worse than no answer.
  if (
    isJpeg(buf) &&
    (buf.length < 4 || buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9)
  ) {
    return `la ${label} esta incompleta (${buf.length} bytes, sin el marcador final del JPEG): la captura se corto`;
  }
  return null;
}

/** Signatures System.Drawing decodes. Short on purpose: three bytes tell a PNG from a JPEG from a wall of zeroes, which is the whole question being asked. */
const FORMATS: Buffer[] = [
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  Buffer.from([0x47, 0x49, 0x46, 0x38]),
  Buffer.from([0x42, 0x4d]),
  Buffer.from([0x49, 0x49, 0x2a]),
  Buffer.from([0x4d, 0x4d]),
];

function isJpeg(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

/** First bytes as hex plus printable ASCII: enough to tell PNG from text from a JPEG. */
function headBytes(buf: Buffer): string {
  const slice = buf.subarray(0, 8);
  const hex = [...slice].map((v) => v.toString(16).padStart(2, '0')).join(' ');
  const ascii = [...slice]
    .map((v) => (v >= 0x20 && v < 0x7f ? String.fromCharCode(v) : '.'))
    .join('');
  return `${hex} ("${ascii}")`;
}

/**
 * Refusals the compare script makes on purpose, each with the one sentence the model
 * gets. The token is what PowerShell throws; the detail is bytes, paths and header
 * hex, none of which need translating.
 */
const REFUSALS: Record<string, (detail: string) => string> = {
  'missing-frame': (d) => `no encontre ${d}`,
  'empty-frame': (d) => `${d}: no hay imagen que decodificar`,
  'not-an-image': (d) => `${d}: no tiene la firma de ningun formato de imagen`,
  'truncated-frame': (d) => `${d}: la captura esta a medias`,
  undecodable: (d) => `${d}: ni Node ni System.Drawing la reconocen como una imagen`,
};

/** Pull the refusal out of PowerShell's stderr, if it is one of ours. */
function readRefusal(stderr: string): string | null {
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.trim();
    const at = line.indexOf(`${REFUSAL_PREFIX}: `);
    if (at < 0) continue;
    const body = line.slice(at + REFUSAL_PREFIX.length + 2);
    const sep = body.indexOf(' | ');
    if (sep < 0) return body;
    const token = body.slice(0, sep);
    const detail = body.slice(sep + 3);
    return REFUSALS[token] ? REFUSALS[token](detail) : detail;
  }
  return null;
}

/**
 * The first line PowerShell printed that is not its own furniture: "At line N char M",
 * the quoted script line and its `~~~` marker (both start with `+`), and the
 * CategoryInfo / FullyQualifiedErrorId block. A parse error prints the message only
 * AFTER the quoted line, which used to come back as the reason («+ $bmp = …»).
 */
export function firstRealLine(stderr: string): string | null {
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(En l[ií]nea|At line|\+|~+$)/i.test(line)) continue;
    return line;
  }
  return null;
}

export async function compareFiles(
  fileA: string,
  fileB: string,
  options: CompareOptions = {},
  run: PowerShellRunner = defaultPowerShellRunner(),
): Promise<FrameDiff> {
  if (!existsSync(fileA) || !existsSync(fileB))
    return notCompared('no existe una de las dos capturas en disco');

  // Try fast in-process Node.js comparison first when both files are valid images;
  // fall back to PowerShell System.Drawing for exotic formats or unreadable files.
  try {
    const bufA = readFileSync(fileA);
    const bufB = readFileSync(fileB);
    const problem =
      frameProblem('captura anterior', bufA) ?? frameProblem('captura posterior', bufB);
    if (problem) return notCompared(problem);
    const fast = compareFramesFast(bufA, bufB, options);
    if (fast) return fast;
  } catch {
    // Fall through to PowerShell path
  }

  return compareFilesPowerShell(fileA, fileB, options, run);
}

/** Explicit PowerShell System.Drawing comparison path (fallback and benchmark baseline). */
export async function compareFilesPowerShell(
  fileA: string,
  fileB: string,
  options: CompareOptions = {},
  run: PowerShellRunner = defaultPowerShellRunner(),
): Promise<FrameDiff> {
  if (!existsSync(fileA) || !existsSync(fileB))
    return notCompared('no existe una de las dos capturas en disco');

  let stdout: string;
  try {
    const { stdout: out } = await run(
      buildCompareScript(fileA, fileB, options),
      COMPARE_TIMEOUT_MS,
    );
    stdout = out;
  } catch (err) {
    const stderr = stderrOf(err);
    const refusal = readRefusal(stderr);
    const reason = refusal ?? firstRealLine(stderr) ?? 'PowerShell termino sin decir por que';
    // `err` alone is unreadable: it carries the whole generated script and a stderr that
    // has already lost its accents to the console code page. The reason is broken out on
    // its own so a grep for it is enough to find the cause.
    log.warn('frame compare failed', { reason, stderr, err: { code: errCode(err) } });
    return notCompared(reason);
  }

  const m = new RegExp(`${RESULT_PREFIX}\\|([\\d.]+)\\|([\\d.]+)\\|(-?\\d+)\\|(-?\\d+)`).exec(
    stdout,
  );
  if (!m)
    return notCompared(
      `PowerShell termino bien pero no devolvio numeros (${JSON.stringify(stdout.slice(0, 120))})`,
    );
  return verdict(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), options.at);
}

/** PowerShell fallback for a multi-ROI diff, one script for the whole frame pair. */
export async function compareFilesManyPowerShell(
  fileA: string,
  fileB: string,
  ats: MultiRoi[],
  options: Pick<CompareOptions, 'width' | 'height'> = {},
  run: PowerShellRunner = defaultPowerShellRunner(),
): Promise<MultiDiff> {
  if (!existsSync(fileA) || !existsSync(fileB))
    return multiNotCompared('no existe una de las dos capturas en disco', ats.length);

  let stdout: string;
  try {
    const { stdout: out } = await run(
      buildCompareScript(fileA, fileB, { ...options, ats }),
      COMPARE_TIMEOUT_MS,
    );
    stdout = out;
  } catch (err) {
    const stderr = stderrOf(err);
    const refusal = readRefusal(stderr);
    const reason = refusal ?? firstRealLine(stderr) ?? 'PowerShell termino sin decir por que';
    log.warn('multi frame compare failed', { reason, stderr, err: { code: errCode(err) } });
    return multiNotCompared(reason, ats.length);
  }

  // Layout of the array script: PA1|ratio|cx|cy|local0,local1,...
  const m = new RegExp(`${RESULT_PREFIX}\\|([\\d.]+)\\|(-?\\d+)\\|(-?\\d+)\\|([\\d.,]*)`).exec(
    stdout,
  );
  if (!m) {
    return multiNotCompared(
      `PowerShell termino bien pero no devolvio numeros (${JSON.stringify(stdout.slice(0, 120))})`,
    );
  }
  const ratios = (m[4] ?? '')
    .split(',')
    .filter((part) => part.length > 0)
    .map((part) => Number(part));
  const localRatios = ats.map((_, i) => {
    const value = ratios[i];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  });
  const ratio = Number(m[1]);
  return {
    changed: ratio >= 0.0006,
    ratio,
    centroidX: Number(m[2]),
    centroidY: Number(m[3]),
    localRatios,
  };
}

/** The "comparison never ran" shape for a multi-ROI diff. */
function multiNotCompared(reason: string, count = 0): MultiDiff {
  return {
    changed: false,
    ratio: 0,
    centroidX: -1,
    centroidY: -1,
    localRatios: Array.from({ length: count }, () => 0),
    failed: true,
    reason,
  };
}

function stderrOf(err: unknown): string {
  const e = err as { stderr?: unknown };
  return typeof e.stderr === 'string' ? e.stderr : '';
}

function errCode(err: unknown): number | string | undefined {
  const e = err as { code?: unknown };
  return typeof e.code === 'number' || typeof e.code === 'string' ? e.code : undefined;
}

/**
 * The PowerShell that does the actual comparison, as a pure function.
 *
 * Exported so it can be inspected and tested without a screen: the arithmetic lives
 * in PowerShell because System.Drawing is what already decodes our JPEGs, and the
 * first version of this had a bug in exactly the part that is hardest to see from
 * the outside.
 *
 * Two conventions with the Node side. The single line of output is prefixed with
 * `RESULT_PREFIX`, so a decode that produced nothing cannot be mistaken for a diff of
 * zeroes. Every deliberate refusal throws `pa-frame: <token> | <detail>`, which
 * `compareFiles` turns into one specific sentence instead of "the comparison failed".
 */
export function buildCompareScript(
  fileA: string,
  fileB: string,
  options: CompareOptions = {},
): string {
  const w = clamp(options.width ?? 320, 32, 1920);
  // Several ROIs on the same pair: one script, one pass. An empty array is a
  // whole-frame comparison in the same array layout. The single-`at` script
  // below is left byte-for-byte as it was so its output shape and tests hold.
  if (options.ats) {
    return buildMultiCompareScript(fileA, fileB, w, options.ats);
  }
  const at = options.at;
  const radius = clamp(options.radius ?? 40, 4, 400);
  // The ROI is expressed in the coordinate space of the frames, which is the same
  // size the frames were captured at, so no further scaling is needed here.
  const roi = at ? { x: Math.round(at.x), y: Math.round(at.y), r: Math.round(radius) } : null;

  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
# Every deliberate refusal starts with ${REFUSAL_PREFIX}: and a token, so the caller can
# say WHICH frame was unusable and WHY instead of repeating a generic failure.
#
# These checks exist because of the worst error message in this whole path.
# [System.Drawing.Image]::FromFile reports a file with no decodable image as
# OutOfMemoryException "Memoria insuficiente." — the same text a real out-of-memory
# produces — which sent an entire debugging session after memory on a machine with
# plenty of it. Reading the bytes first turns that shrug into a sentence: this file,
# this many bytes, these first bytes. A file whose writer has not finished also lands
# here, and gets the truncated/short answer rather than the decoder's.
#
# Several signatures, not just JPEG, because \`Screenshot.mimeType\` is a string and
# browser captures arrive as PNG. The decoder is left to do what it is good at.
function Open-Frame([string]$p, [string]$label) {
  if (-not [System.IO.File]::Exists($p)) { throw '${REFUSAL_PREFIX}: missing-frame | la ' + $label + ' no esta en disco (' + $p + ')' }
  $bytes = [System.IO.File]::ReadAllBytes($p)
  $len = $bytes.Length
  if ($len -lt 4) { throw '${REFUSAL_PREFIX}: empty-frame | la ' + $label + ' tiene ' + $len + ' bytes' }
  $head = ''
  for ($i = 0; $i -lt 4; $i++) { $head += $bytes[$i].ToString('x2') + ' ' }
  $head = $head.Trim()
  $known = ($bytes[0] -eq 0xff -and $bytes[1] -eq 0xd8) -or
           ($bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50) -or
           ($bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49) -or
           ($bytes[0] -eq 0x42 -and $bytes[1] -eq 0x4d) -or
           ($bytes[0] -eq 0x49 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x2a) -or
           ($bytes[0] -eq 0x4d -and $bytes[1] -eq 0x4d)
  if (-not $known) {
    throw '${REFUSAL_PREFIX}: not-an-image | la ' + $label + ' tiene ' + $len + ' bytes y empieza por ' + $head
  }
  if ($bytes[0] -eq 0xff -and $bytes[1] -eq 0xd8 -and ($bytes[$len - 2] -ne 0xff -or $bytes[$len - 1] -ne 0xd9)) {
    throw '${REFUSAL_PREFIX}: truncated-frame | la ' + $label + ' tiene ' + $len + ' bytes y le falta el marcador final del JPEG'
  }
  try {
    return [System.Drawing.Image]::FromFile($p)
  } catch {
    throw '${REFUSAL_PREFIX}: undecodable | la ' + $label + ' tiene ' + $len + ' bytes y cabecera ' + $head + ' pero System.Drawing no la decodifico: ' + $_.Exception.Message
  }
}
$probe = Open-Frame ${psString(fileA)} 'captura anterior'
$checkB = Open-Frame ${psString(fileB)} 'captura posterior'
# The comparison grid is derived from the FIRST frame's aspect ratio rather than being
# a fixed 320x180. Hardcoding the grid stretches every frame that is not exactly 16:9,
# and a stretched frame puts the region of interest somewhere other than where the
# click was — which silently turns "did anything change under my cursor" into a
# question about a different part of the screen. This machine is 1234x823, which is not
# 16:9 at all.
$long = [Math]::Max($probe.Width, $probe.Height)
$scale = ${w} / [double]$long
$W = [int][Math]::Max(16, [Math]::Round($probe.Width * $scale))
$H = [int][Math]::Max(16, [Math]::Round($probe.Height * $scale))
$probe.Dispose()
$checkB.Dispose()
function Load-Gray([string]$p) {
  $src = [System.Drawing.Image]::FromFile($p)
  $bmp = New-Object System.Drawing.Bitmap $W, $H
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  # HighQualityBicubic: nearest-neighbour resampling turns a small layout shift into
  # a large apparent diff, and then every frame looks changed.
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $W, $H)
  $g.Dispose()
  $src.Dispose()
  $out = New-Object 'System.Byte[]' ($W * $H)
  $k = 0
  for ($y = 0; $y -lt $H; $y++) {
    for ($x = 0; $x -lt $W; $x++) {
      $c = $bmp.GetPixel($x, $y)
      # Luma, not RGB: a hue shift at equal brightness is a real UI state change
      # (a button turning green) that an RGB distance mostly misses.
      $out[$k] = [byte]([Math]::Min(255, [int](0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B)))
      $k++
    }
  }
  $bmp.Dispose()
  return $out
}
$A = Load-Gray ${psString(fileA)}
$B = Load-Gray ${psString(fileB)}
${
  roi
    ? `
# The point of interest arrives in the coordinate space of the frame the model was
# shown, so it is scaled by the same factor the grid was built with. Missing this is
# what made the region of interest land somewhere other than the click.
$roiX = [int][Math]::Round(${roi.x} * $scale)
$roiY = [int][Math]::Round(${roi.y} * $scale)
$roiR = [int][Math]::Max(4, [Math]::Round(${roi.r} * $scale))
$roiX1 = [Math]::Max(0, $roiX - $roiR)
$roiY1 = [Math]::Max(0, $roiY - $roiR)
$roiX2 = [Math]::Min($W - 1, $roiX + $roiR)
$roiY2 = [Math]::Min($H - 1, $roiY + $roiR)
# The ROI AREA, not the number of changed pixels inside it. Dividing by the changed
# count instead answers "how clustered is the change" when the question is "how much
# of the area under the cursor changed", and it makes a single changed pixel look
# like a complete response.
$roiArea = ($roiX2 - $roiX1 + 1) * ($roiY2 - $roiY1 + 1)`
    : `
$roiArea = 1`
}
# Per-pixel luma tolerance. 12 rather than the more common 24 because the thing that
# matters most here is text appearing: anti-aliased glyph edges on a light background
# shift luma by far less than a quarter of the range, and at 24 they vanish entirely.
$tol = 12
$flags = New-Object 'System.Byte[]' ($W * $H)
$diff = 0
for ($y = 0; $y -lt $H; $y++) {
  for ($x = 0; $x -lt $W; $x++) {
    $i = $y * $W + $x
    if ([Math]::Abs([int]$A[$i] - [int]$B[$i]) -gt $tol) {
      $flags[$i] = 1
      $diff++
    }
  }
}
# Second pass: only count changed pixels that touch another changed pixel.
# A caret, a clock tick and dithering are isolated specks; typed text, an opened menu
# and a toggled button are contiguous shapes. Requiring a neighbour is what separates
# "something happened" from "the screen is alive".
$clustered = 0
$local = 0
$sumX = 0
$sumY = 0
for ($y = 0; $y -lt $H; $y++) {
  for ($x = 0; $x -lt $W; $x++) {
    $i = $y * $W + $x
    if ($flags[$i] -eq 0) { continue }
${roi ? `    $inRoi = ($x -ge $roiX1 -and $x -le $roiX2 -and $y -ge $roiY1 -and $y -le $roiY2)` : '    $inRoi = $false'}
    $touching = $false
    if ($x -gt 0 -and $flags[$i - 1] -eq 1) { $touching = $true }
    elseif ($x -lt ($W - 1) -and $flags[$i + 1] -eq 1) { $touching = $true }
    elseif ($y -gt 0 -and $flags[$i - $W] -eq 1) { $touching = $true }
    elseif ($y -lt ($H - 1) -and $flags[$i + $W] -eq 1) { $touching = $true }
    if (-not $touching) { continue }
    $clustered++
    if ($inRoi) { $local++ }
    $sumX += $x
    $sumY += $y
  }
}
$total = $W * $H
$ratio = $clustered / [double]$total
$localRatio = $local / [double]$roiArea
$cx = if ($clustered -gt 0) { [int]($sumX / $clustered) } else { -1 }
$cy = if ($clustered -gt 0) { [int]($sumY / $clustered) } else { -1 }
Write-Output "${RESULT_PREFIX}|$ratio|$localRatio|$cx|$cy"
  `;
}

/**
 * Same comparison as `buildCompareScript`, but for an ARRAY of ROIs in one
 * script and one grid pass. Output layout:
 * `PA1|<ratio>|<cx>|<cy>|<local0>,<local1>,...` with invariant decimal points.
 */
function buildMultiCompareScript(fileA: string, fileB: string, w: number, ats: MultiRoi[]): string {
  const count = ats.length;
  const xs = ats.map((r) => Math.round(r.x)).join(',');
  const ys = ats.map((r) => Math.round(r.y)).join(',');
  const rs = ats.map((r) => Math.round(clamp(r.radius ?? 40, 4, 400))).join(',');
  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
function Open-Frame([string]$p, [string]$label) {
  if (-not [System.IO.File]::Exists($p)) { throw '${REFUSAL_PREFIX}: missing-frame | la ' + $label + ' no esta en disco (' + $p + ')' }
  $bytes = [System.IO.File]::ReadAllBytes($p)
  $len = $bytes.Length
  if ($len -lt 4) { throw '${REFUSAL_PREFIX}: empty-frame | la ' + $label + ' tiene ' + $len + ' bytes' }
  $head = ''
  for ($i = 0; $i -lt 4; $i++) { $head += $bytes[$i].ToString('x2') + ' ' }
  $head = $head.Trim()
  $known = ($bytes[0] -eq 0xff -and $bytes[1] -eq 0xd8) -or
           ($bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50) -or
           ($bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49) -or
           ($bytes[0] -eq 0x42 -and $bytes[1] -eq 0x4d) -or
           ($bytes[0] -eq 0x49 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x2a) -or
           ($bytes[0] -eq 0x4d -and $bytes[1] -eq 0x4d)
  if (-not $known) {
    throw '${REFUSAL_PREFIX}: not-an-image | la ' + $label + ' tiene ' + $len + ' bytes y empieza por ' + $head
  }
  if ($bytes[0] -eq 0xff -and $bytes[1] -eq 0xd8 -and ($bytes[$len - 2] -ne 0xff -or $bytes[$len - 1] -ne 0xd9)) {
    throw '${REFUSAL_PREFIX}: truncated-frame | la ' + $label + ' tiene ' + $len + ' bytes y le falta el marcador final del JPEG'
  }
  try {
    return [System.Drawing.Image]::FromFile($p)
  } catch {
    throw '${REFUSAL_PREFIX}: undecodable | la ' + $label + ' tiene ' + $len + ' bytes y cabecera ' + $head + ' pero System.Drawing no la decodifico: ' + $_.Exception.Message
  }
}
$probe = Open-Frame ${psString(fileA)} 'captura anterior'
$checkB = Open-Frame ${psString(fileB)} 'captura posterior'
$long = [Math]::Max($probe.Width, $probe.Height)
$scale = ${w} / [double]$long
$W = [int][Math]::Max(16, [Math]::Round($probe.Width * $scale))
$H = [int][Math]::Max(16, [Math]::Round($probe.Height * $scale))
$probe.Dispose()
$checkB.Dispose()
function Load-Gray([string]$p) {
  $src = [System.Drawing.Image]::FromFile($p)
  $bmp = New-Object System.Drawing.Bitmap $W, $H
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $W, $H)
  $g.Dispose()
  $src.Dispose()
  $out = New-Object 'System.Byte[]' ($W * $H)
  $k = 0
  for ($y = 0; $y -lt $H; $y++) {
    for ($x = 0; $x -lt $W; $x++) {
      $c = $bmp.GetPixel($x, $y)
      $out[$k] = [byte]([Math]::Min(255, [int](0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B)))
      $k++
    }
  }
  $bmp.Dispose()
  return $out
}
$A = Load-Gray ${psString(fileA)}
$B = Load-Gray ${psString(fileB)}
$roiCount = ${count}
$rx = @(${xs})
$ry = @(${ys})
$rr = @(${rs})
$roiX1 = New-Object 'int[]' $roiCount
$roiY1 = New-Object 'int[]' $roiCount
$roiX2 = New-Object 'int[]' $roiCount
$roiY2 = New-Object 'int[]' $roiCount
$roiArea = New-Object 'int[]' $roiCount
for ($r = 0; $r -lt $roiCount; $r++) {
  $cx0 = [int][Math]::Round($rx[$r] * $scale)
  $cy0 = [int][Math]::Round($ry[$r] * $scale)
  $rad = [int][Math]::Max(4, [Math]::Round($rr[$r] * $scale))
  $roiX1[$r] = [Math]::Max(0, $cx0 - $rad)
  $roiY1[$r] = [Math]::Max(0, $cy0 - $rad)
  $roiX2[$r] = [Math]::Min($W - 1, $cx0 + $rad)
  $roiY2[$r] = [Math]::Min($H - 1, $cy0 + $rad)
  $roiArea[$r] = ($roiX2[$r] - $roiX1[$r] + 1) * ($roiY2[$r] - $roiY1[$r] + 1)
}
$tol = 12
$flags = New-Object 'System.Byte[]' ($W * $H)
$clus = New-Object 'System.Byte[]' ($W * $H)
for ($y = 0; $y -lt $H; $y++) {
  for ($x = 0; $x -lt $W; $x++) {
    $i = $y * $W + $x
    if ([Math]::Abs([int]$A[$i] - [int]$B[$i]) -gt $tol) { $flags[$i] = 1 }
  }
}
$clustered = 0
$sumX = 0
$sumY = 0
for ($y = 0; $y -lt $H; $y++) {
  for ($x = 0; $x -lt $W; $x++) {
    $i = $y * $W + $x
    if ($flags[$i] -eq 0) { continue }
    $touching = $false
    if ($x -gt 0 -and $flags[$i - 1] -eq 1) { $touching = $true }
    elseif ($x -lt ($W - 1) -and $flags[$i + 1] -eq 1) { $touching = $true }
    elseif ($y -gt 0 -and $flags[$i - $W] -eq 1) { $touching = $true }
    elseif ($y -lt ($H - 1) -and $flags[$i + $W] -eq 1) { $touching = $true }
    if (-not $touching) { continue }
    $clustered++
    $clus[$i] = 1
    $sumX += $x
    $sumY += $y
  }
}
$local = New-Object 'int[]' $roiCount
for ($r = 0; $r -lt $roiCount; $r++) {
  $n = 0
  for ($y = $roiY1[$r]; $y -le $roiY2[$r]; $y++) {
    $row = $y * $W
    for ($x = $roiX1[$r]; $x -le $roiX2[$r]; $x++) {
      if ($clus[$row + $x] -eq 1) { $n++ }
    }
  }
  $local[$r] = $n
}
$total = $W * $H
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$ratioS = ($clustered / [double]$total).ToString('0.##########', $inv)
$cx = if ($clustered -gt 0) { [int]($sumX / $clustered) } else { -1 }
$cy = if ($clustered -gt 0) { [int]($sumY / $clustered) } else { -1 }
$locals = New-Object 'string[]' $roiCount
for ($r = 0; $r -lt $roiCount; $r++) {
  $locals[$r] = ($local[$r] / [double][Math]::Max(1, $roiArea[$r])).ToString('0.##########', $inv)
}
Write-Output ("${RESULT_PREFIX}|" + $ratioS + "|" + $cx + "|" + $cy + "|" + ($locals -join ','))
  `;
}

/**
 * Turn the numbers into a verdict.
 *
 * Both thresholds are deliberately asymmetric, because the two mistakes are not
 * equally expensive. Saying "nothing happened" when something did costs one extra
 * step. Saying "it worked" when it did not is what produces the click-again loop
 * this whole file exists to break.
 *
 * The numbers below were calibrated by running this against a real desktop: typing
 * ten characters into Notepad moves roughly 0.15% of a 320x180 comparison grid once
 * noise is rejected, and an idle screen moves 0.02%. The gate sits between them with
 * room on both sides. They are a calibration on this machine's screenshots, not a
 * general constant, and `PA_SCREENSHOT_MAX_EDGE` changes them.
 */
export function verdict(
  ratio: number,
  localRatio: number,
  centroidX: number,
  centroidY: number,
  at?: { x: number; y: number },
): FrameDiff {
  // ~35 clustered pixels out of 57600. Lower than this and a blinking caret, which
  // is isolated by construction, would read as a real change.
  const CHANGED = 0.0006;
  // 1% inside the ROI. A control that responds almost always redraws its own box.
  const LOCAL = 0.01;

  if (ratio < CHANGED) {
    return {
      changed: false,
      ratio,
      localRatio,
      movedAway: false,
      verdict:
        'VERIFICACION: la pantalla NO ha cambiado. La accion no ha surtido efecto: ' +
        'el elemento puede estar en otro sitio, tapado, o tus coordenadas estar mal. ' +
        'Haz una captura nueva y busca el elemento en ella en lugar de repetir el clic.',
    };
  }

  if (at && localRatio < LOCAL) {
    return {
      changed: true,
      ratio,
      localRatio,
      movedAway: true,
      verdict:
        `VERIFICACION: la pantalla ha cambiado (${pct(ratio)} de la imagen) pero NADA se movio donde has hecho ` +
        `la accion (${pct(localRatio)}). El cambio esta en (${centroidX},${centroidY}), lejos del punto. ` +
        'Has pulsado el control equivocado o algo detras de la ventana ha reaccionado. ' +
        'Captura de nuevo y localiza el elemento antes de repetir.',
    };
  }

  const near = at ? ` y ${pct(localRatio)} justo en el punto de la accion` : '';
  return {
    changed: true,
    ratio,
    localRatio,
    movedAway: false,
    verdict: `VERIFICACION: la accion ha tenido efecto (${pct(ratio)} de la imagen${near}).`,
  };
}

function pct(v: number): string {
  return `${Math.round(v * 1000) / 10}%`;
}

/**
 * The verdict for a comparison that never happened.
 *
 * This is deliberately NOT the same sentence as "the screen did not change", because
 * that is the one thing this file must never say when it does not know. Telling the
 * model an action was inert when the diff never ran is the same defect as the
 * `verify()` that used to return null without acting: a false negative that pushes the
 * agent into a retry loop it has no reason to be in. So the shape stays (callers branch
 * on `changed`) and the sentence says plainly that the answer is unknown, names the
 * reason, and tells the model what to do instead of guessing.
 */
export function notCompared(reason: string): FrameDiff {
  return {
    changed: false,
    ratio: 0,
    localRatio: 0,
    movedAway: false,
    failed: true,
    verdict:
      `VERIFICACION: no he podido comparar las capturas, asi que NO se puede saber si la accion ha tenido ` +
      `efecto — no lo tomes como que no ha pasado nada. Motivo: ${reason}. ` +
      'Haz una captura nueva y observa el estado actual antes de decidir si repites la accion.',
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * One captured frame. Structurally identical to what `WindowsScreen.screenshot()`
 * returns (and to `ScreenShot` in tools/computer.ts) so the same buffer can travel
 * from the backend into `compareFrames`/`verifyBatch` without conversion.
 */
export interface Screenshot {
  image: Buffer;
  mimeType: string;
  /** Size of the image as returned to the model. Regions live in this space. */
  width: number;
  height: number;
  /** Real desktop size the frame was taken from, for scaleRegion translations. */
  nativeWidth: number;
  nativeHeight: number;
  /** Virtual desktop origin (can be negative on multi-monitor setups). */
  originX?: number;
  originY?: number;
  /** Set when a requested ROI crop could not be performed and the full frame is returned instead. */
  detail?: string;
}

/** Default maximum age for reusing a captured frame as the next `before` (ms). */
export const DEFAULT_BASELINE_MAX_AGE_MS = 500;

/** A full frame remembered by a `FrameBaseline`, with when it was taken. */
export interface TimedScreenshot extends Screenshot {
  takenAt: number;
}

/** Desktop geometry a reusable baseline must have been captured from. */
export interface BaselineGeometry {
  nativeWidth: number;
  nativeHeight: number;
  /** Virtual desktop origin; omitted means the default (0,0). */
  originX?: number;
  originY?: number;
}

/**
 * The remembered frame if it is very recent and from the same native desktop, or
 * null when the caller must take a fresh baseline.
 *
 * Conservative on purpose: a stale frame would make an old state look like "before"
 * and report a change that the action never caused. Only an age bound and identical
 * native geometry are checked; the caller is responsible for only reusing a frame
 * when it knows nothing has painted since (i.e. immediately after its own capture).
 */
export function reusableBaseline(
  previous: TimedScreenshot | null | undefined,
  native: BaselineGeometry,
  now = Date.now(),
  maxAgeMs = DEFAULT_BASELINE_MAX_AGE_MS,
): Screenshot | null {
  if (!previous || previous.image.length === 0) return null;
  if (previous.width <= 0 || previous.height <= 0) return null;
  if (previous.nativeWidth <= 0 || previous.nativeHeight <= 0) return null;
  if (native.nativeWidth <= 0 || native.nativeHeight <= 0) return null;
  if (previous.nativeWidth !== native.nativeWidth) return null;
  if (previous.nativeHeight !== native.nativeHeight) return null;
  // Same monitor layout: a frame from the left monitor is not a valid baseline
  // for the right one, even when both are the same size.
  if ((previous.originX ?? 0) !== (native.originX ?? 0)) return null;
  if ((previous.originY ?? 0) !== (native.originY ?? 0)) return null;
  if (now - previous.takenAt > Math.max(0, maxAgeMs)) return null;
  return {
    image: previous.image,
    mimeType: previous.mimeType,
    width: previous.width,
    height: previous.height,
    nativeWidth: previous.nativeWidth,
    nativeHeight: previous.nativeHeight,
    ...(previous.originX !== undefined ? { originX: previous.originX } : {}),
    ...(previous.originY !== undefined ? { originY: previous.originY } : {}),
    ...(previous.detail ? { detail: previous.detail } : {}),
  };
}

/**
 * Remembers the last full frame so the next verify pass can use it as `before`
 * instead of paying a fresh capture.
 *
 * This is the capability hook for the verify flow in `src/tools/computer.ts`
 * (which is owned elsewhere): call `remember()` after every full-frame capture —
 * notably the post-action one already taken by `verify()` — and `reuse()` at the
 * start of the next action, passing `backend.screenSize()`. When it returns a
 * frame, use it as `before`; otherwise capture a fresh one. Cropped (roi) captures
 * must never be remembered, since their geometry no longer covers the desktop.
 */
export class FrameBaseline {
  #frame: TimedScreenshot | null = null;

  /** Remember a full-frame capture taken now (or at `now`). */
  remember(shot: Screenshot, now = Date.now()): void {
    if (shot.image.length === 0) return;
    if (shot.width <= 0 || shot.height <= 0) return;
    if (shot.nativeWidth <= 0 || shot.nativeHeight <= 0) return;
    this.#frame = { ...shot, takenAt: now };
  }

  /**
   * The remembered frame if reusable for `native`, otherwise null. On a miss the
   * memory is cleared so a stale frame cannot be returned later.
   */
  reuse(
    native: BaselineGeometry,
    now = Date.now(),
    maxAgeMs = DEFAULT_BASELINE_MAX_AGE_MS,
  ): Screenshot | null {
    const frame = reusableBaseline(this.#frame, native, now, maxAgeMs);
    if (!frame) {
      this.#frame = null;
      return null;
    }
    return frame;
  }

  clear(): void {
    this.#frame = null;
  }

  get has(): boolean {
    return this.#frame !== null;
  }
}

export interface BatchPair {
  before: Screenshot;
  after: Screenshot;
  /**
   * Where this pair's action was expected to have an effect, in the pixel space
   * of the pair's own frames. Absent means "anywhere counts", which is what an
   * untargeted action like typing deserves.
   */
  roi?: Region;
}

export interface BatchVerdict {
  /** At least one pair changed where it should, and none changed only elsewhere. */
  done: boolean;
  /** One line the model can act on. */
  reason: string;
  /** Pairs that left a footprint inside their own roi (or anywhere, when none given). */
  changed: number;
  total: number;
}

/**
 * One verdict for a whole batch of before/after pairs.
 *
 * The batch tool needs this because N per-action verdict lines is exactly the
 * token traffic the batch exists to remove: the model reads one sentence and
 * decides once whether to proceed or re-observe. Done means "at least one pair
 * changed AND no pair shows a regression", where a regression is a `movedAway`
 * diff — the screen moved, but not under the roi that action was aiming at. A
 * completely inert pair is NOT a regression: some actions (a keypress into an
 * inert field) legitimately do nothing, and failing the whole batch for that
 * would cry wolf once per run.
 */
export async function verifyBatch(pairs: BatchPair[]): Promise<BatchVerdict> {
  if (pairs.length === 0) {
    return {
      done: false,
      reason: 'VERIFICACION: no habia acciones que verificar en el lote.',
      changed: 0,
      total: 0,
    };
  }
  let changed = 0;
  let regressions = 0;
  let uncomparable = 0;
  // The batch's pairs deliberately share the two frames and differ only in the
  // window they watch. One diff per frame pair (not per ROI) is the whole point:
  // decoding the same bytes N times paid N PowerShell round trips / N decodes.
  // Identical ROIs inside a pair still reuse one slot in the array.
  const diffs: FrameDiff[] = [];
  interface GroupEntry {
    pairIndex: number;
    at?: { x: number; y: number };
    roiIndex?: number;
  }
  interface Group {
    before: Buffer;
    after: Buffer;
    rois: MultiRoi[];
    roiIndexByKey: Map<string, number>;
    entries: GroupEntry[];
  }
  const groups: Group[] = [];
  pairs.forEach((pair, pairIndex) => {
    let group = groups.find((g) => g.before === pair.before.image && g.after === pair.after.image);
    if (!group) {
      group = {
        before: pair.before.image,
        after: pair.after.image,
        rois: [],
        roiIndexByKey: new Map(),
        entries: [],
      };
      groups.push(group);
    }
    if (pair.roi) {
      // The roi arrives as a rectangle and the comparer wants a point plus a
      // radius: the centre with half the long side covers the same ground while
      // keeping the existing local-diff machinery untouched.
      const roi = pair.roi;
      const at = { x: roi.x + roi.width / 2, y: roi.y + roi.height / 2 };
      const radius = Math.max(roi.width, roi.height) / 2;
      const key = `${at.x},${at.y},${radius}`;
      let roiIndex = group.roiIndexByKey.get(key);
      if (roiIndex === undefined) {
        roiIndex = group.rois.length;
        group.rois.push({ ...at, radius });
        group.roiIndexByKey.set(key, roiIndex);
      }
      group.entries.push({ pairIndex, at, roiIndex });
    } else {
      group.entries.push({ pairIndex });
    }
  });

  for (const group of groups) {
    const multi = await compareFramesMany(group.before, group.after, group.rois);
    for (const entry of group.entries) {
      diffs[entry.pairIndex] = multi.failed
        ? notCompared(multi.reason ?? 'la comparacion no se pudo ejecutar')
        : verdict(
            multi.ratio,
            entry.roiIndex === undefined ? 0 : (multi.localRatios[entry.roiIndex] ?? 0),
            multi.centroidX,
            multi.centroidY,
            entry.at,
          );
    }
  }

  for (const diff of diffs) {
    if (diff.changed && !diff.movedAway) changed++;
    if (diff.movedAway) regressions++;
    if (diff.failed) uncomparable++;
  }
  const done = changed >= 1 && regressions === 0;
  return {
    done,
    reason: batchReason(done, changed, regressions, pairs.length, uncomparable),
    changed,
    total: pairs.length,
  };
}

function batchReason(
  done: boolean,
  changed: number,
  regressions: number,
  total: number,
  uncomparable: number,
): string {
  if (regressions > 0) {
    return (
      `VERIFICACION: ${regressions} de ${total} acciones del lote cambiaron la pantalla LEJOS de ` +
      'donde se esperaba: has tocado el control equivocado o algo detras ha reaccionado. ' +
      'Captura de nuevo y localiza los elementos antes de repetir el lote.'
    );
  }
  // Counted before the "nothing happened" line below, because that line is a lie when
  // the comparison never ran: the whole point of `notCompared` is that "I could not
  // look" and "I looked and saw nothing" must never be the same sentence.
  if (uncomparable === total) {
    return (
      `VERIFICACION: no he podido comparar NINGUNA de las ${total} acciones del lote, asi que no se puede ` +
      'saber si han tenido efecto — no lo tomes como que no ha pasado nada. Mira el log del daemon para el ' +
      'motivo exacto (captura vacia, bytes que no son una imagen, o captura incompleta) y captura de nuevo.'
    );
  }
  if (changed === 0 && uncomparable > 0) {
    return (
      `VERIFICACION: de las ${total} acciones del lote, ${total - uncomparable} no dejaron huella y ` +
      `${uncomparable} no se pudieron comparar (fallo al decodificar la captura, no ausencia de cambios). ` +
      'No repitas el lote entero: captura y comprueba el estado actual.'
    );
  }
  if (changed === 0) {
    return (
      `VERIFICACION: la pantalla NO ha cambiado tras el lote (0 de ${total} acciones dejaron ` +
      'huella). No repitas las mismas acciones: captura y busca los elementos de nuevo.'
    );
  }
  if (done) {
    return `VERIFICACION: el lote ha tenido efecto (${changed} de ${total} acciones dejaron huella).`;
  }
  return `VERIFICACION: sin cambios claros en el lote (${changed} de ${total}).`;
}

/**
 * Capture just one region of the screen.
 *
 * `roi` is in the pixel space of the capture the backend returns (the model's
 * screenshot space). The crop deliberately keeps that capture scale instead of
 * resampling: after a ROI screenshot the model's coordinates must keep the SAME
 * scale factor it was using before, or every subsequent click silently shifts.
 * `nativeWidth`/`nativeHeight` carry the region's real desktop size so callers
 * can translate with `scaleRegion` when they need real pixels.
 *
 * There is no native JPEG decoder in Node and this project adds no image
 * dependency, so the crop goes through System.Drawing in PowerShell — the same
 * mechanism `compareFrames` and `captureScript` already rely on. When that is
 * not possible (Defender, session 0, a corrupt frame) the full capture comes
 * back with a `detail` note instead of an exception: a missing crop degrades one
 * screenshot, and a thrown error would kill the whole batch around it.
 */
export async function captureRoi(
  screen: Pick<WindowsScreen, 'screenshot'>,
  roi: Region,
): Promise<Screenshot> {
  let shot: Screenshot;
  try {
    shot = await screen.screenshot();
  } catch (err) {
    log.warn('roi capture failed', { err });
    return {
      image: Buffer.alloc(0),
      mimeType: 'image/jpeg',
      width: 0,
      height: 0,
      nativeWidth: 0,
      nativeHeight: 0,
      detail: `no pude capturar la pantalla para el ROI (${err instanceof Error ? err.message : String(err)})`,
    };
  }

  const frame: Region = { x: 0, y: 0, width: shot.width, height: shot.height };
  const crop = clipRegion(roi, frame);
  if (!crop) {
    return {
      ...shot,
      detail: 'el ROI no se pudo recortar: queda fuera de la captura, va la captura completa',
    };
  }
  if (crop.width === frame.width && crop.height === frame.height && crop.x === 0 && crop.y === 0) {
    return shot;
  }

  try {
    const image = await cropJpeg(shot.image, crop);
    // The crop's real desktop size: one scaleRegion call, same maths the click
    // path uses in the other direction.
    const native = scaleRegion(crop, frame, {
      x: 0,
      y: 0,
      width: shot.nativeWidth,
      height: shot.nativeHeight,
    });
    return {
      image,
      mimeType: 'image/jpeg',
      width: crop.width,
      height: crop.height,
      nativeWidth: native.width,
      nativeHeight: native.height,
    };
  } catch (err) {
    log.warn('roi crop failed', { err });
    return {
      ...shot,
      detail: `el ROI no se pudo recortar (${err instanceof Error ? err.message : String(err)}), va la captura completa`,
    };
  }
}

/** execFile timeout for the ROI crop (ms). */
const CROP_TIMEOUT_MS = 20_000;

/** Crop one JPEG rectangle in PowerShell. Throws on failure; the caller degrades. */
async function cropJpeg(
  input: Buffer,
  crop: Region,
  run: PowerShellRunner = defaultPowerShellRunner(),
): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'pa-crop-'));
  const src = join(dir, 'in.jpg');
  const out = join(dir, 'out.jpg');
  try {
    writeFileSync(src, input);
    try {
      await run(buildCropScript(src, out, crop), CROP_TIMEOUT_MS);
    } catch (err) {
      // execFile's message is `Command failed: powershell.exe … -Command <script>`:
      // kilobytes of script in the `detail` the model reads. Same trimming as the
      // desktop calls (#504): PowerShell's own sentence, or a plain timeout line.
      throw powerShellError(err, CROP_TIMEOUT_MS);
    }
    if (!existsSync(out)) throw new Error('el recorte no generó ningún archivo');
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The PowerShell that performs the crop, as a pure function — same contract as
 * `buildCompareScript`: inspectable and testable without a screen.
 *
 * DrawImage with explicit source/destination rectangles rather than `Bitmap.Clone`
 * because Clone throws on indexed pixel formats that JPEG decoding can produce,
 * and the failure would land in the caller's degrade path for no good reason.
 */
export function buildCropScript(fileIn: string, fileOut: string, crop: Region): string {
  const x = Math.round(crop.x);
  const y = Math.round(crop.y);
  const w = Math.max(1, Math.round(crop.width));
  const h = Math.max(1, Math.round(crop.height));
  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile(${psString(fileIn)})
$bmp = New-Object System.Drawing.Bitmap ${w}, ${h}
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.DrawImage($src, (New-Object System.Drawing.Rectangle(0, 0, ${w}, ${h})), (New-Object System.Drawing.Rectangle(${x}, ${y}, ${w}, ${h})), [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()
$src.Dispose()
$bmp.Save(${psString(fileOut)}, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$bmp.Dispose()
Write-Output 'ok'
`;
}
