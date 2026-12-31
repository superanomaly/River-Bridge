import { boardCommands } from './commands/board.js';
import { conversationCommands } from './commands/conversation.js';
import { gatewayCommands } from './commands/gateway.js';
import { lowLevelCommands } from './commands/lowlevel.js';
import { modelCommands } from './commands/models.js';
import { needsCommands } from './commands/needs.js';
import { runtimeCommands } from './commands/runtime.js';
import { threadCommands } from './commands/threads.js';
import { utilityCommands } from './commands/utility.js';

export const COMMANDS = Object.freeze({
  ...conversationCommands,
  ...threadCommands,
  ...modelCommands,
  ...needsCommands,
  ...boardCommands,
  ...runtimeCommands,
  ...lowLevelCommands,
  ...gatewayCommands,
  ...utilityCommands,
});
