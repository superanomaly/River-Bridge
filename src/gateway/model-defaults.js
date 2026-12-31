const ONE_MILLION = 1_000_000;

const MODEL_FAMILY_PATTERNS = Object.freeze([/deepseek/i, /kimi|moonshot/i]);

export function defaultContextWindowFor(modelId) {
  const id = String(modelId ?? '');
  if (!id) return 0;
  return MODEL_FAMILY_PATTERNS.some((pattern) => pattern.test(id)) ? ONE_MILLION : 0;
}
