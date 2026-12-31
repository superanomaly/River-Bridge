function couldBeToolCall(text) {
  const trimmed = text.replace(/^\s+/, '');
  if (trimmed === '') return true;
  if (trimmed.startsWith('{')) return true;
  const fence = /^(`{1,3})(json)?\s*/.exec(trimmed);
  if (!fence) return false;
  const rest = trimmed.slice(fence[0].length);
  return rest === '' || rest.startsWith('{');
}

export function createDeltaEmitter({ onDelta, guardToolCall = false, holdAlways = false, maxContentChars = Number.POSITIVE_INFINITY }) {
  let holding = guardToolCall || holdAlways;
  let held = '';
  let sent = 0;

  const push = (text) => {
    if (!text || sent >= maxContentChars) return;
    const room = maxContentChars - sent;
    const chunk = text.length > room ? text.slice(0, room) : text;
    sent += chunk.length;
    onDelta({ type: 'content', text: chunk });
  };

  return {
    emit(event) {
      if (!event || !event.text) return;
      if (event.type === 'reasoning') {
        onDelta(event);
        return;
      }
      if (holdAlways) {
        held += event.text;
        return;
      }
      if (!holding) {
        push(event.text);
        return;
      }
      held += event.text;
      if (couldBeToolCall(held)) return;
      holding = false;
      const text = held;
      held = '';
      push(text);
    },
  };
}
