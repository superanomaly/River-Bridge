// Menjalankan proses anak secara lintas platform dengan timeout, stdin, dan batas output.
//
// Batas output (R-7): stdout/stderr yang sangat besar tidak ditampung tanpa batas —
// setelah `maxOutputBytes` tercapai, sisa output dibuang (tetap di-drain agar proses
// anak tidak menggantung karena pipa penuh) dan `truncated` diset true.
// Timeout membunuh pohon proses (anak + cucu) di Windows (taskkill /T) dan POSIX.

import { spawn } from 'node:child_process';

const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024; // 16 MiB per stream

function killTree(child) {
  const pid = child?.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return;
    } catch {
      /* jatuh ke child.kill */
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL'); // grup proses (bila detached)
      return;
    } catch {
      /* bukan pemimpin grup */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* proses mungkin sudah selesai */
  }
}

/**
 * Jalankan `command args...` dan kumpulkan stdout/stderr.
 * Mengembalikan { code, signal, stdout, stderr, timedOut, truncated, spawnError }.
 * Kode 69 dipakai bila executable tidak bisa dijalankan (ENOENT dsb.),
 * kode 3 bila melewati timeout.
 */
export function runProcess(command, args = [], { input, timeoutMs, env, cwd, maxOutputBytes = DEFAULT_MAX_OUTPUT } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        env: env ?? process.env,
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ code: 69, signal: null, stdout: '', stderr: String(err?.message ?? err), timedOut: false, truncated: false, spawnError: err });
      return;
    }

    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let settled = false;
    let timedOut = false;
    const limit = Number(maxOutputBytes) > 0 ? Number(maxOutputBytes) : DEFAULT_MAX_OUTPUT;

    const timer = timeoutMs && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, timeoutMs)
      : null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const size = Buffer.byteLength(chunk, 'utf8');
      if (stdoutBytes + size > limit) {
        truncated = true;
        const room = Math.max(0, limit - stdoutBytes);
        if (room > 0) stdout += Buffer.from(chunk, 'utf8').subarray(0, room).toString('utf8');
        stdoutBytes = limit;
        return;
      }
      stdout += chunk;
      stdoutBytes += size;
    });
    child.stderr.on('data', (chunk) => {
      const size = Buffer.byteLength(chunk, 'utf8');
      if (stderrBytes + size > limit) {
        truncated = true;
        const room = Math.max(0, limit - stderrBytes);
        if (room > 0) stderr += Buffer.from(chunk, 'utf8').subarray(0, room).toString('utf8');
        stderrBytes = limit;
        return;
      }
      stderr += chunk;
      stderrBytes += size;
    });
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stdin.on('error', () => {}); // EPIPE bila anak menutup stdin lebih awal

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        code: 69,
        signal: null,
        stdout,
        stderr: `${stderr}${stderr && !stderr.endsWith('\n') ? '\n' : ''}${err?.message ?? err}`,
        timedOut,
        truncated,
        spawnError: err,
      });
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: timedOut ? 3 : code ?? 1, signal, stdout, stderr, timedOut, truncated });
    });

    // stdin selalu ditutup: perintah yang membaca stdin (mis. `thread new -`) tidak menggantung.
    try {
      if (input !== undefined && input !== null) child.stdin.end(input);
      else child.stdin.end();
    } catch {
      /* pipa mungkin sudah tertutup */
    }
  });
}
