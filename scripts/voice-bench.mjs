#!/usr/bin/env node
/**
 * Benchmark: cold per-phrase PowerShell + C# Add-Type spawn vs warm persistent
 * speaker host dispatch (no audio hardware required).
 *
 * Usage: node scripts/voice-bench.mjs
 */

import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const COLD_ITERS = Number(process.env.VOICE_BENCH_COLD_ITERS || 5);
const WARM_ITERS = Number(process.env.VOICE_BENCH_WARM_ITERS || 20);

const COLD_SCRIPT = `
Add-Type -TypeDefinition 'using System;using System.Text;using System.Runtime.InteropServices;public class PaMciSpkBench{[DllImport("winmm.dll",CharSet=CharSet.Unicode)]public static extern int mciSendString(string c,StringBuilder r,int l,IntPtr h);}'
[Console]::Out.WriteLine('OK')
`;

const WARM_HOST_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PaMciHostBench {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendString(string c, StringBuilder r, int l, IntPtr h);

  private static void Emit(string line) {
    Console.Out.WriteLine(line);
    Console.Out.Flush();
  }

  public static void Run() {
    var queue = new BlockingCollection<string>();
    var reader = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) queue.Add(line);
      } catch {
      } finally {
        queue.CompleteAdding();
      }
    });
    reader.IsBackground = true;
    reader.Start();
    Emit("READY");
    while (true) {
      string cmd;
      if (!queue.TryTake(out cmd, -1)) break;
      if (cmd == null) break;
      var trimmed = cmd.Trim();
      if (trimmed == "QUIT") break;
      if (trimmed == "PING") { Emit("PONG"); continue; }
      if (trimmed == "STOP") { Emit("STOPPED"); continue; }
      if (trimmed.StartsWith("PLAY ")) {
        var path = trimmed.Substring(5).Trim();
        var alias = "spk" + Guid.NewGuid().ToString("N").Substring(0, 8);
        var rc = mciSendString("open \"" + path + "\" alias " + alias, null, 0, IntPtr.Zero);
        if (rc != 0) { Emit("ERR open"); continue; }
        mciSendString("close " + alias, null, 0, IntPtr.Zero);
        Emit("OK");
      }
    }
  }
}
'@
[PaMciHostBench]::Run()
`;

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((a, b) => a + b, 0);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  return {
    n: samples.length,
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    p50Ms: Number(pick(0.5).toFixed(2)),
    p95Ms: Number(pick(0.95).toFixed(2)),
    avgMs: Number((sum / Math.max(1, samples.length)).toFixed(2)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
}

function runColdOnce() {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const encoded = Buffer.from(COLD_SCRIPT, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(stderr.trim() || `cold exit ${code}`));
      else resolve(performance.now() - t0);
    });
  });
}

function startWarmHost() {
  const t0 = performance.now();
  const encoded = Buffer.from(WARM_HOST_SCRIPT, 'utf16le').toString('base64');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let buf = '';
  const waiters = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    for (;;) {
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl).replace(/\r$/, '').trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const next = waiters.shift();
      next?.resolve(line);
    }
  });
  const nextLine = () =>
    new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
    });
  child.on('error', (err) => {
    while (waiters.length) waiters.shift()?.reject(err);
  });
  child.on('close', (code) => {
    while (waiters.length) waiters.shift()?.reject(new Error(`host exit ${code}`));
  });
  const ready = nextLine().then((line) => {
    if (line !== 'READY') throw new Error(`unexpected ready line: ${line}`);
    return performance.now() - t0;
  });
  const dispatch = async (cmd) => {
    const start = performance.now();
    child.stdin.write(`${cmd}\n`);
    await nextLine();
    return performance.now() - start;
  };
  const dispose = () => {
    try {
      child.stdin.write('QUIT\n');
      child.stdin.end();
    } catch {
      // ignore
    }
    try {
      child.kill();
    } catch {
      // ignore
    }
  };
  return { ready, dispatch, dispose };
}

async function main() {
  if (process.platform !== 'win32') {
    console.log(
      JSON.stringify(
        { skipped: true, reason: 'Windows PowerShell MCI benchmark requires win32' },
        null,
        2,
      ),
    );
    return;
  }

  const coldSamples = [];
  for (let i = 0; i < COLD_ITERS; i++) {
    coldSamples.push(await runColdOnce());
  }

  const host = startWarmHost();
  const warmPingSamples = [];
  const warmPlayDispatchSamples = [];
  let hostStartupMs = 0;
  try {
    hostStartupMs = await host.ready;
    for (let i = 0; i < WARM_ITERS; i++) {
      warmPingSamples.push(await host.dispatch('PING'));
    }
    for (let i = 0; i < WARM_ITERS; i++) {
      warmPlayDispatchSamples.push(await host.dispatch('PLAY C:\\__voice_bench_nonexistent__.wav'));
    }
  } finally {
    host.dispose();
  }

  const cold = stats(coldSamples);
  const warmPing = stats(warmPingSamples);
  const warmPlayDispatch = stats(warmPlayDispatchSamples);
  const speedup = Number((cold.avgMs / Math.max(0.01, warmPlayDispatch.avgMs)).toFixed(1));
  const savedMsPerPhrase = Number((cold.avgMs - warmPlayDispatch.avgMs).toFixed(2));

  const report = {
    platform: process.platform,
    cold,
    hostStartupMs: Number(hostStartupMs.toFixed(2)),
    warmPing,
    warmPlayDispatch,
    speedupFactor: speedup,
    savedMsPerPhrase,
  };

  console.log('=== Voice Speaker Pipeline Benchmark (Cold vs Warm Persistent Host) ===');
  console.log(
    `Cold per-phrase spawn + Add-Type (n=${cold.n}): avg=${cold.avgMs} ms, p50=${cold.p50Ms} ms, min=${cold.minMs} ms, max=${cold.maxMs} ms`,
  );
  console.log(`Persistent host one-time startup: ${report.hostStartupMs} ms`);
  console.log(
    `Warm PING dispatch (n=${warmPing.n}): avg=${warmPing.avgMs} ms, p50=${warmPing.p50Ms} ms, min=${warmPing.minMs} ms, max=${warmPing.maxMs} ms`,
  );
  console.log(
    `Warm PLAY+MCI dispatch (n=${warmPlayDispatch.n}): avg=${warmPlayDispatch.avgMs} ms, p50=${warmPlayDispatch.p50Ms} ms, min=${warmPlayDispatch.minMs} ms, max=${warmPlayDispatch.maxMs} ms`,
  );
  console.log(`Speedup: ${speedup}x faster (${savedMsPerPhrase} ms saved per spoken phrase)`);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
