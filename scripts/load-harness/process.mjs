/**
 * THE MACHINE, AND THE SERVER PROCESS ON IT
 * ==========================================
 *
 * A CPU or RSS number without the machine it was taken on is not a measurement; it is a
 * rumour with a unit. Every report this harness prints carries the machine spec next to
 * the numbers, and this file is where that spec comes from.
 *
 * WHAT IS MEASURED, AND HOW
 * -------------------------
 * `sampleProcess` reads the operating system's own accounting for a process id:
 *
 *   · Linux   — `/proc/<pid>/stat` (utime + stime, in clock ticks) and
 *               `/proc/<pid>/status` (VmRSS). One read of two files, no subprocess.
 *   · Windows — one `Get-Process -Id <pid>` call, which reports the same two things
 *               (`CPU` is total processor seconds, `WorkingSet64` is the resident set).
 *               Spawning PowerShell per sample would cost more than the sample, so the
 *               CPU and the RSS are fetched together and cached for the sample interval.
 *   · Anything else — NOT MEASURED. The report says so rather than printing a zero.
 *
 * THE CPU NUMBER IS A DIFFERENCE, NOT A LEVEL
 * -------------------------------------------
 * `CPU` from the OS is CUMULATIVE processor seconds since the process started. A
 * percentage needs a baseline and a window, so `sampleProcess` returns the raw counter
 * and the caller differences it. That difference is what the harness reports, and the
 * window it was taken over is reported with it.
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT DO
 * ----------------------------------------
 * It does not estimate, extrapolate, or "assume a typical server". A box that is not
 * there is a box that is not there, and the report says "not measured" with the reason.
 */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';

import { summarizeDurations } from './stats.mjs';

const execFileAsync = promisify(execFile);

/** Linux clock ticks per second. `getconf CLK_TCK` is 100 on every Linux we care about. */
const LINUX_CLOCK_TICKS_PER_SECOND = 100;

/**
 * The machine this run happened on.
 *
 * @returns {{cpuModel: string, cpuCores: number, totalRamBytes: number, os: string, osRelease: string, arch: string, nodeVersion: string}}
 */
export function machineSpec() {
  const cpus = os.cpus();
  return {
    cpuModel: cpus.length > 0 ? cpus[0].model.trim() : 'unknown',
    cpuCores: cpus.length,
    totalRamBytes: os.totalmem(),
    os: os.platform(),
    osRelease: os.release(),
    arch: os.arch(),
    nodeVersion: process.version,
    // The load generator shares the box with the server it is measuring. That is not a
    // footnote; it is the reason the harness reports its OWN cpu and rss beside the
    // server's, so a reader can see how much of the box the measurement itself took.
    note: 'The load generator runs on the same machine as the server unless --server-url names a different host.',
  };
}

/**
 * Read one process's cumulative CPU seconds and current RSS.
 *
 * @param {number} pid
 * @returns {Promise<{cpuSeconds: number, rssBytes: number}|null>} null when the process
 *   cannot be read (gone, foreign, or an unsupported platform).
 */
export async function sampleProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (os.platform() === 'linux') return sampleProcessLinux(pid);
  if (os.platform() === 'win32') return sampleProcessWindows(pid);
  return null;
}

async function sampleProcessLinux(pid) {
  let stat;
  let status;
  try {
    [stat, status] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf8'),
      readFile(`/proc/${pid}/status`, 'utf8'),
    ]);
  } catch {
    return null;
  }
  // The comm field is parenthesised and may contain spaces, so the fields after it are
  // counted from the LAST ')' rather than by splitting the whole line.
  const closing = stat.lastIndexOf(')');
  if (closing < 0) return null;
  const fields = stat.slice(closing + 2).split(' ');
  // After the comm field, index 0 is `state`; utime is field 14 and stime field 15 in
  // the full layout, so they are index 11 and 12 here.
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
  const rssMatch = /VmRSS:\s+(\d+)\s+kB/.exec(status);
  const rssKilobytes = rssMatch ? Number(rssMatch[1]) : NaN;
  return {
    cpuSeconds: (utime + stime) / LINUX_CLOCK_TICKS_PER_SECOND,
    rssBytes: Number.isFinite(rssKilobytes) ? rssKilobytes * 1024 : NaN,
  };
}

async function sampleProcessWindows(pid) {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { "$($p.CPU)|$($p.WorkingSet64)" }`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const [cpuText, rssText] = trimmed.split('|');
    const cpuSeconds = Number(cpuText);
    const rssBytes = Number(rssText);
    if (!Number.isFinite(cpuSeconds)) return null;
    return { cpuSeconds, rssBytes: Number.isFinite(rssBytes) ? rssBytes : NaN };
  } catch {
    return null;
  }
}

/**
 * Find the process listening on a TCP port.
 *
 * Used when the harness ATTACHES to a server it did not start: the CPU and RSS of that
 * server are worth having, and the port is the only handle the harness has.
 *
 * @param {number} port
 * @returns {Promise<number|null>}
 */
export async function discoverPidOnPort(port) {
  if (!Number.isInteger(port) || port <= 0) return null;
  if (os.platform() === 'linux') {
    try {
      const { stdout } = await execFileAsync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      const first = stdout.trim().split('\n').map((line) => line.trim()).filter(Boolean)[0];
      const pid = Number(first);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }
  if (os.platform() === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'netstat.exe',
        ['-ano', '-p', 'TCP'],
        { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
      );
      const lines = stdout.split(/\r?\n/);
      for (const line of lines) {
        if (!line.includes(`:${port}`)) continue;
        if (!/LISTENING/i.test(line)) continue;
        const parts = line.trim().split(/\s+/);
        const pid = Number(parts[parts.length - 1]);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
      return null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * A running sampler for one process.
 *
 * The class owns the WINDOW arithmetic, because a CPU percentage that forgets its own
 * baseline is the classic way to publish a wrong number: the caller gets a level where
 * it wanted a rate.
 */
export class ProcessSampler {
  /**
   * @param {number|null} pid The process to watch, or null when it is unknown.
   * @param {number} intervalMs How often to sample.
   */
  constructor(pid, intervalMs = 2_000) {
    this.pid = Number.isInteger(pid) && pid > 0 ? pid : null;
    this.intervalMs = intervalMs;
    this.cpuPercentSamples = [];
    this.rssBytesSamples = [];
    this.lastSample = null;
    this.timer = null;
    this.unsupported = false;
  }

  /** True when there is a process to watch. */
  get watchable() {
    return this.pid !== null;
  }

  /** Take one sample now. Safe to call before the first sample. */
  async sampleNow() {
    if (this.pid === null) return null;
    const sample = await sampleProcess(this.pid);
    if (!sample) {
      this.unsupported = true;
      return null;
    }
    const now = Date.now();
    if (this.lastSample) {
      const elapsedSeconds = (now - this.lastSample.at) / 1000;
      if (elapsedSeconds > 0) {
        const cpuSeconds = sample.cpuSeconds - this.lastSample.cpuSeconds;
        // A negative delta means the counter was reset (the process restarted) or the
        // reading was torn. Either way the rate is not computable, and a negative
        // percentage is not a thing.
        if (Number.isFinite(cpuSeconds) && cpuSeconds >= 0) {
          this.cpuPercentSamples.push((cpuSeconds / elapsedSeconds) * 100);
        }
      }
    }
    if (Number.isFinite(sample.rssBytes)) {
      this.rssBytesSamples.push(sample.rssBytes);
    }
    this.lastSample = { at: now, cpuSeconds: sample.cpuSeconds };
    return sample;
  }

  /** Start the sampling loop. */
  start() {
    if (this.timer || this.pid === null) return;
    this.timer = setInterval(() => {
      void this.sampleNow();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  /** Stop the sampling loop. */
  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * The summary of everything sampled.
   *
   * @returns {{pid: number|null, sampleCount: number, cpuPercent: {count: number, min: number|null, p50: number|null, p95: number|null, max: number|null, mean: number|null}, rssBytes: {count: number, min: number|null, p50: number|null, p95: number|null, max: number|null, mean: number|null}, reason: string|null}}
   */
  summary() {
    const reason = this.pid === null
      ? 'no process id for the server (pass --server-pid, or let the harness spawn it)'
      : (this.unsupported
        ? `the operating system refused to report on pid ${this.pid}`
        : null);
    return {
      pid: this.pid,
      sampleCount: this.cpuPercentSamples.length,
      cpuPercent: summarizeDurations(this.cpuPercentSamples),
      rssBytes: summarizeDurations(this.rssBytesSamples),
      reason,
    };
  }
}
