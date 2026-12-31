export { RiverPilot, EXIT } from './client.js';
export { Harness, HARNESS_MAP } from './harness.js';
export {
  DEFAULT_CONFIG,
  loadConfig,
  saveDefaultConfig,
  saveConfig,
  configPath,
  riverConfigPath,
  findExe,
  readRiverConfigSummary,
} from './config.js';
export { RiverPilotError, ExecutableNotFoundError, UsageError } from './errors.js';
export { runProcess } from './proc.js';
export * as format from './format.js';
export { createClient } from './factory.js';
export { createGatewayServer, mapEffort, effortFromThinking, resolveEffort, buildPrompt, contentText, ThreadMap } from './gateway.js';

import { createClient } from './factory.js';

export function open(options = {}) {
  return createClient(options);
}
