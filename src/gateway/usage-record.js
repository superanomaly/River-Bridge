export function recordUsage({ usageLog, settings, clock }, out, { id, stream, kind }) {
  if (!settings.usageLog) return { ok: true };
  const entry = {
    at: new Date(clock()).toISOString(),
    request_id: id,
    kind,
    model: out.model,
    effort: out.effort,
    thread_id: out.result.threadId,
    user: out.user || null,
    conversation_id: out.conversationId || null,
    outcome: out.result.outcome,
    stream: Boolean(stream),
    finish_reason: out.finishReason,
    prompt_tokens: out.usage.prompt_tokens,
    completion_tokens: out.usage.completion_tokens,
    total_tokens: out.usage.total_tokens,
    cached_tokens: out.usage.prompt_tokens_details.cached_tokens,
    reasoning_tokens: out.usage.completion_tokens_details.reasoning_tokens,
    estimated: true,
    duration_ms: out.durationMs,
    tools: out.tools?.length ?? 0,
    max_tokens: out.maxTokens || null,
    context_window: out.contextWindowTokens || null,
  };
  try {
    usageLog.append(entry);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}
