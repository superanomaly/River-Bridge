import crypto from 'node:crypto';

const DEFAULT_TOOL_PARAMETERS = Object.freeze({ type: 'object', properties: {} });
const TOOL_CALL_ID_BYTES = 9;
const SYSTEM_ROLES = new Set(['system', 'developer']);
const CONVERSATION_ROLES = new Set(['user', 'assistant', 'tool', 'function']);
const TOOL_CHOICE_ALIASES = Object.freeze({ none: 'none', auto: 'auto', required: 'required', any: 'required' });
const JSON_FENCE = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

export function contentText(content) {
  if (content === undefined || content === null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (!part || typeof part !== 'object') return '';
        if (typeof part.text === 'string') return part.text;
        if (typeof part.content === 'string') return part.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return String(content);
}

export function normalizeTools(body = {}) {
  const out = [];
  const add = (fn) => {
    if (!fn || typeof fn !== 'object' || !fn.name) return;
    out.push({
      name: String(fn.name),
      description: String(fn.description ?? ''),
      parameters: fn.parameters ?? DEFAULT_TOOL_PARAMETERS,
    });
  };
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    if (!tool || typeof tool !== 'object') continue;
    if (tool.function && typeof tool.function === 'object') add(tool.function);
    else if (tool.type === 'function' || tool.name) add(tool);
  }
  for (const fn of Array.isArray(body.functions) ? body.functions : []) add(fn);
  return out;
}

export function normalizeToolChoice(body = {}) {
  const raw = body.tool_choice ?? body.function_call;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    return TOOL_CHOICE_ALIASES[raw.toLowerCase()] ?? null;
  }
  if (typeof raw === 'object') {
    const name = raw?.function?.name ?? raw?.name;
    if (name) return { name: String(name) };
  }
  return null;
}

function toolSection(tools, toolChoice) {
  const lines = ['[Alat (tools) yang tersedia milik klien]', 'Klien menyediakan fungsi berikut, dengan parameter JSON Schema:'];
  for (const tool of tools) {
    lines.push(`- ${tool.name}${tool.description ? `: ${tool.description}` : ''}`);
    lines.push(`  parameters: ${JSON.stringify(tool.parameters)}`);
  }
  lines.push('Aturan: bila perlu memanggil alat, balas HANYA dengan JSON satu baris tanpa teks lain:');
  lines.push('{"tool_calls":[{"name":"<nama>","arguments":{...}}]}');
  lines.push('Bila tidak perlu memanggil alat, balas dengan teks biasa.');
  if (toolChoice === 'required') lines.push('Anda WAJIB memanggil minimal satu alat pada balasan ini.');
  if (toolChoice && typeof toolChoice === 'object' && toolChoice.name) lines.push(`Panggil alat "${toolChoice.name}" pada balasan ini.`);
  return lines.join('\n');
}

function renderAssistantCall(call) {
  const name = call.function?.name ?? call.name ?? '?';
  const args = typeof call.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function?.arguments ?? call.arguments ?? {});
  return `${name}(${args})`;
}

function renderMessage(message) {
  const text = contentText(message.content);
  if (message.role === 'assistant') {
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : message.function_call ? [{ function: message.function_call }] : [];
    if (calls.length) {
      const described = calls.map(renderAssistantCall).join(', ');
      return `Asisten (memanggil alat): ${described}${text ? `\n${text}` : ''}`;
    }
    return `Asisten: ${text}`;
  }
  if (message.role === 'tool' || message.role === 'function') {
    return `[Hasil alat ${message.name ?? message.tool_call_id ?? ''}]\n${text}`;
  }
  return `Pengguna: ${text}`;
}

function lastUserIndex(conversation) {
  for (let i = conversation.length - 1; i >= 0; i--) {
    if (conversation[i].role === 'user') return i;
  }
  return -1;
}

export function buildPrompt(messages = [], { includeSystem = true, tools = [], toolChoice = null, maxOutputTokens = 0 } = {}) {
  const system = messages.filter((m) => m && SYSTEM_ROLES.has(m.role)).map((m) => contentText(m.content)).filter(Boolean);
  const conversation = messages.filter((m) => m && CONVERSATION_ROLES.has(m.role));
  const lastIndex = lastUserIndex(conversation);
  const history = lastIndex > 0 ? conversation.slice(0, lastIndex) : [];
  const tail = lastIndex >= 0 ? conversation.slice(lastIndex) : conversation.slice(-1);
  const current = tail.length && tail[0].role === 'user'
    ? `[Pesan pengguna]\n${contentText(tail[0].content)}${tail.length > 1 ? `\n\n${tail.slice(1).map(renderMessage).join('\n\n')}` : ''}`
    : tail.map(renderMessage).join('\n\n');

  const parts = [];
  if (includeSystem && system.length) parts.push(`[Instruksi sistem dari klien]\n${system.join('\n\n')}`);
  if (tools.length) parts.push(toolSection(tools, toolChoice));
  if (Number(maxOutputTokens) > 0) parts.push(`[Batas keluaran]\nJawab maksimal ${Number(maxOutputTokens)} token.`);
  if (history.length) parts.push(`[Riwayat percakapan]\n${history.map(renderMessage).join('\n\n')}`);
  if (!parts.length) return current.replace(/^\[Pesan pengguna\]\n/, '');
  return `${parts.join('\n\n')}\n\n${current}`;
}

function toolCallList(parsed) {
  if (Array.isArray(parsed.tool_calls)) return parsed.tool_calls;
  if (parsed.function_call) return [parsed.function_call];
  if (parsed.tool_call) return Array.isArray(parsed.tool_call) ? parsed.tool_call : [parsed.tool_call];
  if (typeof parsed.name === 'string' && ('arguments' in parsed || 'parameters' in parsed)) return [parsed];
  return null;
}

function validArguments(raw) {
  if (typeof raw !== 'string') return JSON.stringify(raw ?? {});
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') return null;
    return raw;
  } catch {
    return null;
  }
}

function toToolCalls(list, toolNames) {
  const calls = [];
  for (const item of list) {
    const fn = item?.function ?? item ?? {};
    const name = String(fn.name ?? item?.name ?? '').trim();
    if (!name) continue;
    if (toolNames.length && !toolNames.includes(name)) continue;
    const args = validArguments(fn.arguments ?? item?.arguments ?? item?.parameters ?? {});
    if (args === null) continue;
    calls.push({
      id: `call_${crypto.randomBytes(TOOL_CALL_ID_BYTES).toString('hex')}`,
      type: 'function',
      function: { name, arguments: args },
    });
  }
  return calls;
}

export function parseToolCalls(text, toolNames = []) {
  const raw = String(text ?? '').trim();
  if (!raw || !raw.includes('{')) return null;
  const candidates = [raw];
  const fence = JSON_FENCE.exec(raw);
  if (fence) candidates.push(fence[1].trim());

  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const list = toolCallList(parsed);
    if (!list || !list.length) continue;
    const calls = toToolCalls(list, toolNames);
    if (calls.length) return calls;
  }
  return null;
}
