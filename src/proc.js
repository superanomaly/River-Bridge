import { spawn } from 'node:child_process';

const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024;
const SPAWN_FAILURE_CODE = 69;
const TIMEOUT_CODE = 3;

function killWindowsTree(pid) {
  try {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function killProcessGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}

function killTree(child) {
  const pid = child?.pid;
  if (!pid) return;
  if (process.platform === 'win32' ? killWindowsTree(pid) : killProcessGroup(pid)) return;
  try {
    child.kill('SIGKILL');
  } catch {
    return;
  }
}

function createCollector(limit) {
  let text = '';
  let bytes = 0;
  let truncated = false;
  return {
    push(chunk) {
      const size = Buffer.byteLength(chunk, 'utf8');
      if (bytes + size <= limit) {
        text += chunk;
        bytes += size;
        return;
      }
      truncated = true;
      const room = Math.max(0, limit - bytes);
      if (room > 0) text += Buffer.from(chunk, 'utf8').subarray(0, room).toString('utf8');
      bytes = limit;
    },
    get text() {
      return text;
    },
    get truncated() {
      return truncated;
    },
  };
}

function closeStdin(child, input) {
  try {
    if (input === undefined || input === null) child.stdin.end();
    else child.stdin.end(input);
  } catch {
    return;
  }
}

function spawnFailed(error, stdout, stderr, timedOut, truncated) {  return {
    code: SPAWN_FAILURE_CODE,
    signal: null,
    stdout,
    stderr: `${stderr}${stderr && !stderr.endsWith('\n') ? '\n' : ''}${error?.message ?? error}`,
    timedOut,
    truncated,
    spawnError: error,
  };
}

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
    } catch (error) {
      resolve(spawnFailed(error, '', '', false, false));
      return;
    }

    const limit = Number(maxOutputBytes) > 0 ? Number(maxOutputBytes) : DEFAULT_MAX_OUTPUT;
    const stdout = createCollector(limit);
    const stderr = createCollector(limit);
    let settled = false;
    let timedOut = false;

    const timer = timeoutMs && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, timeoutMs)
      : null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stdin.on('error', () => {});

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    child.on('error', (error) => {
      finish(spawnFailed(error, stdout.text, stderr.text, timedOut, stdout.truncated || stderr.truncated));
    });

    child.on('close', (code, signal) => {
      finish({
        code: timedOut ? TIMEOUT_CODE : code ?? 1,
        signal,
        stdout: stdout.text,
        stderr: stderr.text,
        timedOut,
        truncated: stdout.truncated || stderr.truncated,
      });
    });

    closeStdin(child, input);
  });
}
