import { mapEffort, nearestEffort } from './effort.js';
import { httpError } from './http.js';
import { defaultContextWindowFor } from './model-defaults.js';

const CORE_MODEL = /^(rp|river-pilot|openai-gateway)$/i;
const MODELS_TTL_MS = 60_000;
const SECONDS_PER_MS = 1000;

function contextWindowOf(entry) {
  const reported = Number(entry?.contextWindow ?? entry?.context_window);
  if (Number.isFinite(reported) && reported > 0) return reported;
  const fallback = defaultContextWindowFor(entry?.id);
  return fallback > 0 ? fallback : null;
}

export function createModelRouter({ harness, settings, clock = () => Date.now() }) {
  let cache = null;
  let cachedAt = 0;
  let defaultModelRequest = null;

  async function getModels({ refresh = false } = {}) {
    const now = clock();
    if (!refresh && cache && now - cachedAt < MODELS_TTL_MS) return cache;
    let result;
    try {
      result = await harness.models();
    } catch {
      return cache;
    }
    if (!result || !result.ok || !Array.isArray(result.json?.models)) return cache;
    cache = result.json.models;
    cachedAt = now;
    return cache;
  }

  async function askDefaultModel() {
    if (typeof harness.modelRoute !== 'function') return '';
    const result = await harness.modelRoute();
    const data = result?.json ?? {};
    const model = data.model ? String(data.model) : '';
    if (!model) return '';
    const provider = data.provider ? String(data.provider) : '';
    return provider && !model.startsWith(`${provider}/`) ? `${provider}/${model}` : model;
  }

  async function resolveDefaultModel() {
    if (settings.defaultModel) return settings.defaultModel;
    if (!defaultModelRequest) {
      defaultModelRequest = askDefaultModel().catch(() => {
        defaultModelRequest = null;
        return '';
      });
    }
    return defaultModelRequest;
  }

  function effectiveEffort(effort, supported) {
    if (effort) return supported ? nearestEffort(effort, supported) : effort;
    if (!settings.defaultEffort) return undefined;
    const mapped = mapEffort(settings.defaultEffort) ?? settings.defaultEffort;
    return supported ? nearestEffort(mapped, supported) : mapped;
  }

  async function resolveRoute(modelInput, effort) {
    const wantsModel = modelInput && !CORE_MODEL.test(modelInput) ? modelInput : '';
    const model = wantsModel || (await resolveDefaultModel());
    let models = await getModels();
    let found = null;
    if (model && models) {
      found = models.find((entry) => entry.id === model) ?? null;
      if (!found && wantsModel) {
        models = await getModels({ refresh: true });
        found = models?.find((entry) => entry.id === model) ?? null;
        if (!found && models) {
          throw httpError(`model tidak ditemukan: ${model}`, {
            statusCode: 404,
            kind: 'invalid_request',
            code: 'model_not_found',
            param: 'model',
          });
        }
      }
    }
    const supported = Array.isArray(found?.efforts) && found.efforts.length ? found.efforts : null;
    return { model, effort: effectiveEffort(effort, supported), modelContextWindow: defaultContextWindowFor(model) };
  }

  async function listModels() {
    const result = await harness.models();
    if (!result || !result.ok || !Array.isArray(result.json?.models)) {
      throw httpError(result?.stderr?.trim() || 'daftar model tidak tersedia dari River Pilot', { statusCode: 502, kind: 'upstream' });
    }
    const created = Math.floor(clock() / SECONDS_PER_MS);
    const data = result.json.models.map((entry) => ({
      id: entry.id,
      object: 'model',
      created,
      owned_by: entry.owner ?? entry.provider ?? 'river-pilot',
      provider: entry.provider,
      api: entry.api,
      efforts: entry.efforts,
      context_window: contextWindowOf(entry),
      badge: entry.offer?.badge ?? null,
    }));
    if (settings.defaultModel && !data.some((entry) => entry.id === settings.defaultModel)) {
      data.unshift({ id: settings.defaultModel, object: 'model', created, owned_by: 'river-pilot', context_window: contextWindowOf({ id: settings.defaultModel }) });
    }
    return data;
  }

  return { getModels, resolveRoute, resolveDefaultModel, listModels };
}
