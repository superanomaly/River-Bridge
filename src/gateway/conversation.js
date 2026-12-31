import { EXIT } from '../errors.js';
import { httpError } from './http.js';
import { randomId } from './ids.js';
import { createTranscriptPoller } from './stream-poller.js';

const BUSY_MIN_MS = 1000;
const ID_BYTES = 3;

function busyError(threadId) {
  return httpError(`thread ${threadId} is still running from a previous request; try again later`, {
    statusCode: 409,
    kind: 'invalid_request',
    code: 'thread_busy',
    param: 'thread_id',
    rpInfo: { thread_id: threadId },
  });
}

function timeoutError({ threadId, requestId, limit }) {
  return httpError(`thread ${threadId} did not finish within ${limit} seconds; thread is still running in River Pilot`, {
    statusCode: 504,
    kind: 'timeout',
    code: 'gateway_timeout',
    rpInfo: { thread_id: threadId, request_id: requestId, outcome: 'timeout' },
  });
}

export function createConversationService({ harness, settings, threadMap, threads, locks, clock = () => Date.now(), warn = () => {} }) {
  const busyUntil = new Map();

  async function measureReasoning(threadId, sinceIso) {
    if (typeof harness.transcript !== 'function' || !threadId) return '';
    try {
      const result = await harness.transcript(threadId);
      const items = Array.isArray(result?.json?.items) ? result.json.items : [];
      return items
        .filter((item) => item && item.kind === 'reasoning' && (!sinceIso || String(item.at ?? '') >= sinceIso))
        .map((item) => String(item.text ?? ''))
        .join('\n');
    } catch (error) {
      warn(`reasoning transcript failed for thread ${threadId}: ${error?.message ?? error}`);
      return '';
    }
  }

  function threadTitle({ key, user, conversationId }) {
    if (key === 'shared') return settings.thread;
    if (user) return `${settings.thread} · ${user}`;
    if (conversationId) return `${settings.thread} · ${conversationId}`;
    return `${settings.thread} · ${randomId(ID_BYTES)}`;
  }

  function settingsPatch(threadId, route, windowTokens) {
    const state = threads.threadState.get(threadId) ?? null;
    const patch = {};
    if (!state) {
      if (route.model) patch.model = route.model;
      if (route.effort) patch.effort = route.effort;
      if (windowTokens > 0) patch.contextWindow = windowTokens;
      return patch;
    }
    if (route.model && state.model !== route.model) patch.model = route.model;
    if (route.effort && state.effort !== route.effort) patch.effort = route.effort;
    if (windowTokens > 0 && (Object.keys(patch).length > 0 || state.contextWindow !== windowTokens)) {
      patch.contextWindow = windowTokens;
    }
    return patch;
  }

  async function applyNewThreadSettings(threadId, windowTokens) {
    if (windowTokens > 0) await threads.applyThreadSettings(threadId, { contextWindow: windowTokens });
  }

  function assertNotBusy(threadId) {
    if (!threadId) return;
    const until = busyUntil.get(threadId);
    if (until && clock() < until) throw busyError(threadId);
    busyUntil.delete(threadId);
  }

  function waitedResult(waited, { threadId, requestId, limit }) {
    if (waited.code === EXIT.STILL_RUNNING) {
      busyUntil.set(threadId, clock() + Math.max(BUSY_MIN_MS, limit * 1000));
      throw timeoutError({ threadId, requestId, limit });
    }
    const data = waited.json ?? {};
    if (waited.code === EXIT.NEEDS_YOU) {
      return {
        outcome: 'needs_you',
        threadId,
        requestId,
        reply: String(data.reply ?? ''),
        question: data.question ?? null,
        approval: data.approval ?? null,
        waited,
        data,
      };
    }
    if (!waited.ok) throw httpError(waited.stderr?.trim() || 'thread failed', { statusCode: 502, kind: 'upstream' });
    return { outcome: data.outcome ?? 'replied', threadId, requestId, reply: String(data.reply ?? ''), waited, data };
  }

  async function converse({ prompt, route, cwd, worktree, branch, flags, threadHint, user, conversationId, timeoutSecs, contextWindow, onDelta = null }) {
    const key = threads.conversationKey({ threadHint, user, conversationId });
    const windowTokens = Number(contextWindow) > 0 ? Number(contextWindow) : 0;
    let knownThreadId = threadHint ? String(threadHint) : null;
    if (!knownThreadId && key) knownThreadId = threadMap.get(key);

    const work = async () => {
      const turnStartedAt = new Date(clock()).toISOString();
      let requestId;
      let fresh = false;
      let threadId = threadHint ? String(threadHint) : null;
      if (!threadId && key) threadId = threadMap.get(key);
      assertNotBusy(threadId);

      const spawn = async () => {
        const created = await threads.createThread({
          title: threadTitle({ key, user, conversationId }),
          model: route.model,
          effort: route.effort,
          cwd,
          worktree,
          branch,
          flags,
          prompt,
        });
        threadId = created.threadId;
        requestId = created.requestId;
        fresh = true;
        threads.threadState.set(threadId, { model: route.model || null, effort: route.effort || null, contextWindow: 0 });
        if (key) threadMap.set(key, threadId);
        await applyNewThreadSettings(threadId, windowTokens);
      };

      if (!threadId && key === 'shared') {
        const existing = await threads.findThreadByTitle(settings.thread);
        if (existing) {
          threadId = existing;
          threadMap.set(key, threadId);
        }
      }

      if (!threadId) {
        await spawn();
      } else {
        const patch = settingsPatch(threadId, route, windowTokens);
        if (Object.keys(patch).length) await threads.applyThreadSettings(threadId, patch);
        const sent = await harness.send(threadId, prompt, { key: undefined });
        if (sent.ok && sent.json?.requestId) {
          requestId = sent.json.requestId;
        } else {
          if (threadHint) {
            const message = sent.stderr?.trim() || `cannot send a message to thread ${threadId}`;
            throw httpError(message, { statusCode: 502, kind: 'upstream' });
          }
          if (key) threadMap.remove(key);
          await spawn();
        }
      }

      const limit = Number(timeoutSecs) > 0 ? Number(timeoutSecs) : settings.timeoutSecs;
      const poller = typeof onDelta === 'function' && settings.streamPollMs > 0
        ? createTranscriptPoller({ harness, threadId, sinceIso: turnStartedAt, intervalMs: settings.streamPollMs, onDelta, warn })
        : null;
      poller?.start();
      let waited;
      try {
        waited = await harness.wait(threadId, requestId, { timeoutSecs: limit });
      } finally {
        if (poller) await poller.stop();
      }
      if (poller) await poller.finalize();
      const transcript = poller ? poller.snapshot() : null;
      await threads.afterReply(threadId, { fresh });
      const result = waitedResult(waited, { threadId, requestId, limit });
      return transcript ? { ...result, transcript } : result;
    };

    const lockIds = [];
    if (key) lockIds.push(`key:${key}`);
    if (knownThreadId) lockIds.push(`thread:${knownThreadId}`);
    if (!lockIds.length) return work();
    return locks.withLocks(lockIds, work);
  }

  return { converse, measureReasoning, busyUntil };
}
