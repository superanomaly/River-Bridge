// Menjalankan proses anak secara lintas platform dengan timeout dan stdin.

import { spawn } from 'node:child_process';

/**
 * Jalankan `command args...` dan kumpulkan stdout/stderr.
 * Mengembalikan { code, signal, stdout, stderr, timedOut, spawnError }.
 * Kode 69 dipakai bila executable tidak bisa dijalankan (ENOENT dsb.),
 * kode 3 bila melewati timeout.
 */
export function runProcess(command, args = [], { input, timeoutMs, env, cwd } = {}) {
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
      resolve({ code: 69, signal: null, stdout: '', stderr: String(err?.message ?? err), timedOut: false, spawnError: err });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const timer = timeoutMs && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            child.kill('SIGKILL');
          } catch {
            /* proses mungkin sudah selesai */
          }
        }, timeoutMs)
      : null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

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
        spawnError: err,
      });
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: timedOut ? 3 : code ?? 1, signal, stdout, stderr, timedOut });
    });

    // stdin selalu ditutup: perintah yang membaca stdin (mis. `call -`) tidak menggantung.
    try {
      if (input !== undefined && input !== null) child.stdin.end(input);
      else child.stdin.end();
    } catch {
      /* pipa mungkin sudah tertutup */
    }
  });
}
