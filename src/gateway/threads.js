import path from 'node:path';
import { httpError } from './http.js';

const MAX_THREAD_STATE_ENTRIES = 5000;

export function createThreadService({ harness, settings, threadMap, warn = () => {} }) {
  const threadState = new Map();

  function remember(threadId, state) {
    threadState.set(threadId, state);
    if (threadState.size > MAX_THREAD_STATE_ENTRIES) threadState.delete(threadState.keys().next().value);
  }

  function conversationKey({ threadHint, user, conversationId }) {
    if (threadHint) return null;
    if (conversationId) return `conv:${conversationId}`;
    if (user) return `user:${user}`;
    if (settings.threadMode === 'shared') return 'shared';
    return null;
  }

  async function findThreadByTitle(title) {
    const list = await harness.threadList({});
    const threads = Array.isArray(list.json) ? list.json : [];
    const existing = threads.find((thread) => thread.title === title);
    return existing ? existing.id : null;
  }

  async function createThread({ title, model, effort, cwd, worktree, branch, flags, prompt }) {
    const result = await harness.create(prompt, {
      title,
      model,
      effort,
      cwd: cwd || settings.cwd || undefined,
      worktree: worktree ?? settings.worktree,
      branch,
      flags: flags ?? settings.flags,
      wait: false,
    });
    if (!result.ok || !result.json?.threadId) {
      throw httpError(result.stderr?.trim() || 'gagal membuat thread', { statusCode: 502, kind: 'upstream' });
    }
    return result.json;
  }

  async function applyThreadSettings(threadId, patch) {
    if (!patch || !Object.keys(patch).length) return;
    let result;
    try {
      result = await harness.setModel(threadId, patch);
    } catch (error) {
      result = { ok: false, stderr: error?.message ?? '' };
    }
    if (!result.ok) {
      const message = String(result.stderr?.trim() || result.json?.error || 'pengaturan thread ditolak model');
      if ('contextWindow' in patch) throw httpError(message, { statusCode: 400, kind: 'invalid_request', param: 'context_window' });
      throw httpError(message, { statusCode: 502, kind: 'upstream' });
    }
    remember(threadId, { ...(threadState.get(threadId) ?? {}), ...patch });
  }

  async function afterReply(threadId, { fresh, contextWindow }) {
    if (!fresh) return;
    if (contextWindow > 0) await applyThreadSettings(threadId, { contextWindow });
    if (!settings.placementAfter) return;
    try {
      await harness.act('set_placement', { id: threadId, placement: settings.placementAfter });
    } catch (error) {
      warn(`gagal memindahkan thread ${threadId} ke ${settings.placementAfter}: ${error?.message ?? error}`);
    }
  }

  async function assertThreadAllowed(threadHint) {
    if (!threadHint) return;
    if (settings.allowExternalThreads) return;
    if (threadMap.hasThread(threadHint)) return;
    let threads = [];
    try {
      const list = await harness.threadList({});
      threads = Array.isArray(list?.json) ? list.json : [];
    } catch (error) {
      warn(`threadList gagal saat memeriksa thread_id: ${error?.message ?? error}`);
    }
    if (threads.some((thread) => thread && String(thread.id) === String(threadHint))) return;
    throw httpError('thread_id tidak dikenali gateway; aktifkan gatewayAllowExternalThreads untuk mengizinkan thread di luar peta', {
      statusCode: 400,
      kind: 'invalid_request',
      param: 'thread_id',
    });
  }

  function allowedCwdRoots() {
    const roots = [];
    if (settings.cwd) roots.push(settings.cwd);
    for (const cwd of settings.allowedCwds) roots.push(cwd);
    return roots.map((root) => path.resolve(String(root)));
  }

  function assertCwdAllowed(cwd) {
    if (cwd === undefined || cwd === null || cwd === '') return '';
    const wanted = String(cwd);
    if (settings.allowOverrides) return wanted;
    const resolved = path.resolve(wanted);
    const ok = allowedCwdRoots().some((root) => resolved === root || resolved.startsWith(root + path.sep));
    if (!ok) {
      throw httpError('rp.cwd tidak diizinkan (atur gatewayCwd / gatewayAllowedCwds)', {
        statusCode: 400,
        kind: 'invalid_request',
        param: 'rp.cwd',
      });
    }
    return wanted;
  }

  function assertOverrides({ branch, worktree, flags }) {
    const used = Boolean(branch) || worktree !== undefined || (Array.isArray(flags) && flags.length);
    if (!used || settings.allowOverrides) return { branch, worktree, flags };
    throw httpError('rp.branch / rp.worktree / rp.flags tidak diizinkan (aktifkan gatewayAllowOverrides)', {
      statusCode: 400,
      kind: 'invalid_request',
      param: 'rp',
    });
  }

  return {
    threadState,
    conversationKey,
    findThreadByTitle,
    createThread,
    applyThreadSettings,
    afterReply,
    assertThreadAllowed,
    assertCwdAllowed,
    assertOverrides,
  };
}
