const STREAM_KINDS = Object.freeze({ reasoning: 'reasoning', assistant: 'content' });

function itemText(item) {
  return typeof item?.text === 'string' ? item.text : '';
}

export function createTranscriptPoller({ harness, threadId, sinceIso = '', intervalMs = 250, onDelta, warn = () => {} }) {
  const emitted = new Map();
  const texts = new Map();
  let reasoning = '';
  let assistant = '';
  let polls = 0;
  let stopped = false;
  let timer = null;
  let inFlight = null;

  function belongsToTurn(item) {
    if (!sinceIso) return true;
    const at = String(item?.at ?? '');
    return !at || at >= sinceIso;
  }

  function collect(kind) {
    const parts = [];
    for (const [key, text] of texts) {
      if (key.startsWith(`${kind}:`)) parts.push(text);
    }
    return parts.join('\n');
  }

  function apply(items) {
    for (const item of items) {
      if (!item || !STREAM_KINDS[item.kind]) continue;
      if (!belongsToTurn(item)) continue;
      const key = `${item.kind}:${String(item.id ?? texts.size)}`;
      const previous = texts.get(key) ?? '';
      const text = itemText(item);
      texts.set(key, text);
      const from = emitted.get(key) ?? 0;
      if (text.length <= from) continue;
      if (from > 0 && !text.startsWith(previous.slice(0, from))) {
        warn(`transcript text for ${key} changed direction; delta skipped`);
        emitted.set(key, text.length);
        continue;
      }
      emitted.set(key, text.length);
      onDelta({ type: STREAM_KINDS[item.kind], text: text.slice(from) });
    }
    reasoning = collect('reasoning');
    assistant = collect('assistant');
  }

  async function pollOnce() {
    try {
      const result = await harness.transcript(threadId);
      const items = Array.isArray(result?.json?.items) ? result.json.items : [];
      if (items.length) apply(items);
    } catch (error) {
      warn(`transcript poll failed for thread ${threadId}: ${error?.message ?? error}`);
    }
    polls += 1;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => {
      inFlight = pollOnce().finally(() => {
        inFlight = null;
        schedule();
      });
    }, intervalMs);
    timer.unref?.();
  }

  return {
    start() {
      if (intervalMs > 0) schedule();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (inFlight) await inFlight;
    },
    async finalize() {
      await pollOnce();
    },
    snapshot() {
      return { reasoning, assistant, polls };
    },
  };
}
