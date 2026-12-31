import { fieldArgs } from './format.js';
import { EXIT } from './errors.js';

export const MAX_PROMPT_BYTES = 1024 * 1024;
const CHEAP_STDIN_BYTES = 2000;
const SAFE_ARG = /^[A-Za-z0-9_+=:,./\\@-]+$/;

function failure(code, stderr, extra = {}) {
  return { code, signal: null, stdout: '', stderr, json: null, ok: false, timedOut: false, truncated: false, ...extra };
}

function promptTooLong(text) {
  const size = Buffer.byteLength(String(text ?? ''), 'utf8');
  if (size <= MAX_PROMPT_BYTES) return null;
  return failure(EXIT.USAGE, `rp: pesan terlalu panjang (${size} byte > ${MAX_PROMPT_BYTES} byte / 1 MiB) — pecah menjadi beberapa pesan\n`);
}

function textOf(message) {
  return message === undefined || message === null ? '' : String(message);
}

export function windowsCommandLine(command = []) {
  const list = Array.isArray(command) ? command.map(String) : [String(command)];
  return list.map((arg) => (arg && SAFE_ARG.test(arg) ? arg : `'${arg.replace(/'/g, "''")}'`)).join(' ');
}

function pendingApprovalIds(pending) {
  const ids = [];
  const approval = pending.json?.approval ?? null;
  const approvalId = approval?.id ?? approval?.request;
  if (approvalId) ids.push(String(approvalId));
  for (const request of Array.isArray(pending.json?.requests) ? pending.json.requests : []) {
    const id = typeof request === 'string' ? request : request?.id ?? request?.request;
    if (id && !ids.includes(String(id))) ids.push(String(id));
  }
  return ids;
}

export class Harness {
  constructor(client, { platform = process.platform } = {}) {
    this.client = client;
    this.platform = platform;
  }

  cli(args, options) {
    return this.client.cli(args, options);
  }

  daemon(args) {
    return this.client.daemon(args);
  }

  act(name, fields = {}) {
    return this.client.cli(['act', String(name), ...fieldArgs(fields)]);
  }

  workflow(op, fields = {}, { thread } = {}) {
    const args = ['workflow', String(op)];
    if (thread) args.push('--thread', String(thread));
    args.push(...fieldArgs(fields));
    return this.client.cli(args);
  }

  backend(method, fields = {}) {
    return this.client.cli(['backend', String(method), ...fieldArgs(fields)]);
  }

  call(request) {
    return this.client.cli(['call', '-'], { input: JSON.stringify(request) });
  }

  raw(args, { json = true, input } = {}) {
    return this.client.cli(args, { json, input });
  }

  state() {
    return this.backend('state');
  }

  threadList({ warp, placement, status, unread = false, needsHuman = false } = {}) {
    const args = ['thread', 'list'];
    if (warp) args.push('--warp', String(warp));
    if (placement) args.push('--placement', String(placement));
    if (status) args.push('--status', String(status));
    if (unread) args.push('--unread');
    if (needsHuman) args.push('--needs-human');
    return this.client.cli(args);
  }

  threadShow(id, { messages } = {}) {
    const args = ['thread', 'show', String(id)];
    if (messages !== undefined && messages !== null) args.push('--messages', String(messages));
    return this.client.cli(args);
  }

  readThread({ id, view = 'records', before, messages } = {}) {
    const threadId = id === undefined || id === null ? '' : String(id);
    if (view === 'transcript') {
      if (!threadId) return Promise.reject(new Error('readThread: view=transcript membutuhkan id'));
      return this.transcript(threadId, { before });
    }
    if (view === 'state') return this.state();
    if (!threadId) return Promise.reject(new Error('readThread: id wajib diisi'));
    return this.threadShow(threadId, { messages });
  }

  transcript(threadId, { before } = {}) {
    const request = { request: 'transcript_page', threadId: String(threadId) };
    if (before !== undefined && before !== null) request.before = Number(before);
    return this.call(request);
  }

  _timeout(timeoutSecs) {
    return Number(timeoutSecs) > 0 ? Number(timeoutSecs) : this.client.defaultTimeoutSecs;
  }

  chiefLatest() {
    return this.client.cli(['chief']);
  }

  chiefSay(message, { wait = true, timeoutSecs, thread, key } = {}) {
    const raw = message === undefined || message === null || message === '' ? '-' : String(message);
    const useStdin = raw === '-' || raw.startsWith('-') || raw.includes('\n') || Buffer.byteLength(raw, 'utf8') > CHEAP_STDIN_BYTES;
    const args = ['chief', useStdin ? '-' : raw];
    if (thread) args.push('--thread', String(thread));
    if (key) args.push('--key', String(key));
    if (wait) args.push('--wait', '--timeout', String(this._timeout(timeoutSecs)));
    if (useStdin && raw !== '-') {
      const tooLong = promptTooLong(raw);
      if (tooLong) return Promise.resolve(tooLong);
    }
    return this.client.cli(args, useStdin && raw !== '-' ? { input: raw } : undefined);
  }

  create(message, { cwd, title, model, effort, worktree, branch, key, wait, timeoutSecs, host, flags } = {}) {
    const text = textOf(message);
    const tooLong = text === '' ? null : promptTooLong(text);
    if (tooLong) return Promise.resolve(tooLong);
    const args = ['thread', 'new', '-'];
    if (host) args.push('--host', String(host));
    if (cwd) args.push('--cwd', String(cwd));
    if (title) args.push('--title', String(title));
    if (model) args.push('--model', String(model));
    if (effort) args.push('--effort', String(effort));
    if (worktree) args.push('--worktree');
    if (branch) args.push('--branch', String(branch));
    if (key) args.push('--key', String(key));
    if (Array.isArray(flags)) for (const flag of flags) args.push('--flag', String(flag));
    if (wait) args.push('--wait', '--timeout', String(this._timeout(timeoutSecs)));
    return this.client.cli(args, text === '' ? undefined : { input: text });
  }

  send(thread, message, { steer = false, wait = false, key, timeoutSecs } = {}) {
    const text = textOf(message);
    const tooLong = text === '' ? null : promptTooLong(text);
    if (tooLong) return Promise.resolve(tooLong);
    const args = ['thread', 'send', String(thread), '-'];
    if (steer) args.push('--steer');
    if (key) args.push('--key', String(key));
    if (wait) args.push('--wait', '--timeout', String(this._timeout(timeoutSecs)));
    return this.client.cli(args, text === '' ? undefined : { input: text });
  }

  wait(thread, request, { timeoutSecs } = {}) {
    return this.client.cli(['thread', 'wait', String(thread), String(request), '--timeout', String(this._timeout(timeoutSecs))]);
  }

  stop(thread) {
    return this.client.cli(['thread', 'stop', String(thread)]);
  }

  move(thread, placement, { warp } = {}) {
    const args = ['thread', 'move', String(thread)];
    if (placement) args.push(String(placement));
    if (warp) args.push('--warp', String(warp));
    return this.client.cli(args);
  }

  rename(thread, title) {
    return this.client.cli(['thread', 'rename', String(thread), String(title)]);
  }

  flag(thread, flagName, { on = true } = {}) {
    const args = ['thread', 'flag', String(thread), String(flagName)];
    if (on === false) args.push('--off');
    return this.client.cli(args);
  }

  models() {
    return this.backend('models');
  }

  modelRoute() {
    return this.backend('model_route');
  }

  async setModel(thread, { model, effort, contextWindow } = {}) {
    let modelValue = model ? String(model) : '';
    let effortValue = effort ? String(effort) : '';
    const hasWindow = contextWindow !== undefined && contextWindow !== null && contextWindow !== '' && Number(contextWindow) > 0;
    if (!modelValue || !effortValue) {
      const current = await this.threadShow(thread, { messages: 0 });
      const threadState = current.json?.thread ?? {};
      if (!modelValue) modelValue = String(threadState.model ?? '');
      if (!effortValue) effortValue = String(threadState.effort ?? '');
      if (!modelValue) {
        const previous = current.stderr ? (current.stderr.endsWith('\n') ? current.stderr : `${current.stderr}\n`) : '';
        return failure(current.code || 1, `${previous}rp: model thread tidak diketahui; berikan --model\n`, {
          json: current.json,
          stdout: current.stdout,
        });
      }
    }
    const fields = { id: String(thread), model: modelValue };
    if (effortValue) fields.effort = effortValue;
    if (hasWindow) fields.contextWindow = Number(contextWindow);
    return this.act('set_model', fields);
  }

  async approveRequest(thread, { request, allow = true } = {}) {
    let requestId = request ? String(request) : '';
    if (!requestId) {
      const pending = await this.waiting(thread);
      const ids = pendingApprovalIds(pending);
      if (ids.length > 1) {
        return failure(EXIT.USAGE, `rp: ada ${ids.length} permintaan tool call tertunda (${ids.join(', ')}); pilih dengan --request <id>\n`);
      }
      if (ids.length === 1) requestId = ids[0];
    }
    if (!requestId) {
      return failure(EXIT.USAGE, 'rp: tidak ada permintaan tool call tertunda di thread ini; sertakan --request <id> (lihat `rp waiting <thread>` atau `rp needs`)\n');
    }
    return this.act('approve', { id: String(thread), allow: Boolean(allow), request: requestId });
  }

  cancelTool(thread, call) {
    return this.act('cancel_tool', { id: String(thread), call: String(call) });
  }

  killThread(thread, { withTools = false } = {}) {
    return this.act(withTools ? 'kill_thread_and_tools' : 'kill_thread', { id: String(thread) });
  }

  resume(thread, request) {
    const fields = { id: String(thread) };
    if (request) fields.request = String(request);
    return this.act('resume', fields);
  }

  sendQueued(thread, request) {
    return this.act('send_queued', { id: String(thread), request: String(request) });
  }

  editQueued(thread, request, prompt) {
    return this.act('edit_queued', { id: String(thread), request: String(request), prompt: String(prompt) });
  }

  deleteQueued(thread, request) {
    return this.act('delete_queued', { id: String(thread), request: String(request) });
  }

  setTitle(thread, title) {
    return this.act('set_title', { id: String(thread), title: String(title) });
  }

  setInstructions(thread, instructions) {
    return this.act('set_instructions', { id: String(thread), instructions: String(instructions) });
  }

  setPlacement(thread, placement) {
    return this.act('set_placement', { id: String(thread), placement: String(placement) });
  }

  setHold(thread, hold) {
    return this.act('set_hold', { id: String(thread), hold: String(hold) });
  }

  setUnread(thread, unread = true) {
    return this.act('set_unread', { id: String(thread), unread: Boolean(unread) });
  }

  setPersistent(thread, { tickSecs } = {}) {
    const fields = { id: String(thread), persistent: tickSecs ? { tickSecs: Number(tickSecs) } : false };
    return this.act('set_persistent', fields);
  }

  setDelegate(thread, delegate = true) {
    return this.act('set_delegate', { id: String(thread), delegate: Boolean(delegate) });
  }

  setReportsTo(thread, parent) {
    return this.act('set_reports_to', { id: String(thread), thread: String(parent) });
  }

  makeIndependent(thread) {
    return this.act('make_independent', { id: String(thread) });
  }

  finishDelegation(thread) {
    return this.act('finish_delegation', { id: String(thread) });
  }

  assignWarp(thread, warp) {
    return this.act('assign_warp', { id: String(thread), warp: String(warp) });
  }

  forkThread(thread) {
    return this.act('fork_thread', { id: String(thread) });
  }

  closeThread(thread) {
    return this.act('close_thread', { id: String(thread) });
  }

  deleteThread(thread) {
    return this.act('delete_thread', { id: String(thread) });
  }

  moveThread(thread, position) {
    return this.act('move_thread', { id: String(thread), position: Number(position) });
  }

  stopAll({ includeActing = false } = {}) {
    return this.act('stop_all', { include_acting: Boolean(includeActing) });
  }

  resumeAll() {
    return this.act('resume_all', {});
  }

  warps() {
    return this.client.cli(['warps']);
  }

  createWarp(name) {
    return this.act('create_warp', { name: String(name) });
  }

  renameWarp(warp, name) {
    return this.act('update_warp', { warp: String(warp), name: String(name) });
  }

  deleteWarp(warp) {
    return this.act('delete_warp', { warp: String(warp) });
  }

  needs() {
    return this.client.cli(['needs']);
  }

  answer(thread, { question, text, choose, skip = false, answers } = {}) {
    const args = ['answer', String(thread)];
    if (question) args.push('--question', String(question));
    if (answers !== undefined) args.push('--answers', typeof answers === 'string' ? answers : JSON.stringify(answers));
    else {
      if (text !== undefined && text !== null) args.push('--text', String(text));
      if (Array.isArray(choose)) for (const choice of choose) args.push('--choose', String(choice));
      else if (typeof choose === 'string') args.push('--choose', choose);
      if (skip) args.push('--skip');
    }
    return this.client.cli(args);
  }

  approvePending(thread, { approval, deny = false } = {}) {
    const args = ['approve', String(thread)];
    if (approval) args.push('--approval', String(approval));
    if (deny) args.push('--deny');
    return this.client.cli(args);
  }

  board({ limit } = {}) {
    const args = ['board'];
    if (limit) args.push('--limit', String(limit));
    return this.client.cli(args);
  }

  search(query) {
    return this.client.cli(['search', String(query)]);
  }

  context(thread) {
    return this.backend('context', { threadId: String(thread) });
  }

  history(thread) {
    return this.backend('history', { threadId: String(thread) });
  }

  waiting(thread) {
    return this.backend('waiting', { threadId: String(thread) });
  }

  searchThreads(query, { limit } = {}) {
    const fields = { query: String(query) };
    if (limit) fields.limit = Number(limit);
    return this.backend('search_threads', fields);
  }

  daily() {
    return this.backend('daily');
  }

  hosts() {
    return this.client.cli(['hosts']);
  }

  targets() {
    return this.client.cli(['target', 'list']);
  }

  addTarget(name, { ssh, socket } = {}) {
    const args = ['target', 'add', String(name)];
    if (ssh) args.push('--ssh', String(ssh));
    if (socket) args.push('--socket', String(socket));
    return this.client.cli(args);
  }

  removeTarget(name) {
    return this.client.cli(['target', 'remove', String(name)]);
  }

  daemonStatus() {
    return this.client.daemon(['status']);
  }

  exec({ host, stdin = false, timeoutSecs, command, input } = {}) {
    const args = ['exec'];
    if (host) args.push('--host', String(host));
    if (stdin) args.push('-i');
    if (timeoutSecs) args.push('--timeout', String(timeoutSecs));
    const list = Array.isArray(command) ? command.map(String) : [String(command)];
    const payload = this.platform === 'win32' && list.length > 1 ? [windowsCommandLine(list)] : list;
    args.push('--', ...payload);
    return this.client.cli(args, { json: false, input });
  }

  skill({ memory = false } = {}) {
    const args = ['skill'];
    if (memory) args.push('--memory');
    return this.client.cli(args, { json: false });
  }

  setup(destination) {
    return this.client.cli(['setup', String(destination)], { json: false });
  }
}

export const HARNESS_MAP = Object.freeze([
  ['raw CLI', 'rp raw <args...>', 'harness.raw(args)'],
  ['cli (mentah)', 'rp raw <args...>', 'harness.cli(args, options)'],
  ['daemon', 'rp daemon <status|start|stop|run|...>', 'harness.daemon(args)'],
  ['act', 'rp act <nama> k=v k:=json ...', 'harness.act(name, fields)'],
  ['workflow', 'rp workflow <op> [--thread T] k=v ...', 'harness.workflow(op, fields, { thread })'],
  ['backend', 'rp backend <method> k=v ...', 'harness.backend(method, fields)'],
  ['call (raw session)', 'rp call <json | ->', 'harness.call(request)'],
  ['state', 'rp raw backend state', 'harness.state()'],
  ['read_thread { view: "records" }', 'rp show <id> [-m N]', 'harness.readThread({ id, view: "records" })'],
  ['read_thread { view: "state" }', 'rp raw backend state', 'harness.readThread({ id, view: "state" })'],
  ['read_thread { view: "transcript" }', 'rp transcript <id> [--before N]', 'harness.readThread({ id, view: "transcript", before })'],
  ['(thread list)', 'rp threads [filter]', 'harness.threadList(filter)'],
  ['(thread show)', 'rp show <id> [-m N]', 'harness.threadShow(id, { messages })'],
  ['(transcript)', 'rp transcript <id> [--before N] [--limit N]', 'harness.transcript(threadId, { before })'],
  ['chief (latest)', 'rp last [-n N]', 'harness.chiefLatest()'],
  ['chief "halo" (wait)', 'rp say "halo"', 'harness.chiefSay("halo", { wait: true })'],
  ['thread new', 'rp new <pesan> [--model --effort --cwd ...]', 'harness.create(message, opts)'],
  ['thread send', 'rp send <thread> <pesan> [--steer --wait --key]', 'harness.send(thread, message, opts)'],
  ['thread wait', 'rp wait <thread> <request>', 'harness.wait(thread, request, opts)'],
  ['thread stop', 'rp stop <thread>', 'harness.stop(thread)'],
  ['thread move', 'rp move <thread> [active|backlog|retired] [--warp W]', 'harness.move(thread, placement, opts)'],
  ['thread rename', 'rp rename <thread> <judul>', 'harness.rename(thread, title)'],
  ['thread flag', 'rp flag <thread> <flag> [--off]', 'harness.flag(thread, flag, opts)'],
  ['models', 'rp models', 'harness.models()'],
  ['model_route', 'rp model-route', 'harness.modelRoute()'],
  ['set model/effort/window', 'rp model <thread> [--model M] [--effort E] [--context-window N] | rp effort <thread> <level>', 'harness.setModel(thread, { model, effort, contextWindow })'],
  ['approve tool (act)', 'rp approve-request <thread> [--request id] [--deny]', 'harness.approveRequest(thread, { request, allow })'],
  ['cancel_tool', 'rp cancel-tool <thread> --call <id>', 'harness.cancelTool(thread, call)'],
  ['kill thread', 'rp kill <thread> [--with-tools]', 'harness.killThread(thread, { withTools })'],
  ['resume', 'rp act resume id=<thread> request=<request>', 'harness.resume(thread, request)'],
  ['send_queued', 'rp act send_queued id=<thread> request=<request>', 'harness.sendQueued(thread, request)'],
  ['edit_queued', 'rp act edit_queued id=<thread> request=<request> prompt=<teks>', 'harness.editQueued(thread, request, prompt)'],
  ['delete_queued', 'rp act delete_queued id=<thread> request=<request>', 'harness.deleteQueued(thread, request)'],
  ['set_title', 'rp act set_title id=<thread> title=<judul>', 'harness.setTitle(thread, title)'],
  ['set_instructions', 'rp act set_instructions id=<thread> instructions=<teks>', 'harness.setInstructions(thread, instructions)'],
  ['set_placement', 'rp act set_placement id=<thread> placement=<active|backlog|retired>', 'harness.setPlacement(thread, placement)'],
  ['set_hold', 'rp act set_hold id=<thread> hold=<teks>', 'harness.setHold(thread, hold)'],
  ['set_unread', 'rp act set_unread id=<thread> unread:=true', 'harness.setUnread(thread, unread)'],
  ['set_persistent', 'rp act set_persistent id=<thread> persistent:=\'{"tickSecs":3600}\'', 'harness.setPersistent(thread, { tickSecs })'],
  ['set_delegate', 'rp act set_delegate id=<thread> delegate:=true', 'harness.setDelegate(thread, delegate)'],
  ['set_reports_to', 'rp act set_reports_to id=<thread> thread=<induk>', 'harness.setReportsTo(thread, parent)'],
  ['make_independent', 'rp act make_independent id=<thread>', 'harness.makeIndependent(thread)'],
  ['finish_delegation', 'rp act finish_delegation id=<thread>', 'harness.finishDelegation(thread)'],
  ['assign_warp', 'rp act assign_warp id=<thread> warp=<warp>', 'harness.assignWarp(thread, warp)'],
  ['fork_thread', 'rp act fork_thread id=<thread>', 'harness.forkThread(thread)'],
  ['close_thread', 'rp act close_thread id=<thread>', 'harness.closeThread(thread)'],
  ['delete_thread', 'rp act delete_thread id=<thread>', 'harness.deleteThread(thread)'],
  ['move_thread', 'rp act move_thread id=<thread> position:=N', 'harness.moveThread(thread, position)'],
  ['stop_all', 'rp act stop_all include_acting:=false', 'harness.stopAll({ includeActing })'],
  ['resume_all', 'rp act resume_all', 'harness.resumeAll()'],
  ['warp list', 'rp warps', 'harness.warps()'],
  ['warp create', 'rp act create_warp name=<nama>', 'harness.createWarp(name)'],
  ['warp rename', 'rp act update_warp warp=<warp> name=<nama>', 'harness.renameWarp(warp, name)'],
  ['warp delete', 'rp act delete_warp warp=<warp>', 'harness.deleteWarp(warp)'],
  ['needs', 'rp needs', 'harness.needs()'],
  ['answer', 'rp answer <thread> ...', 'harness.answer(thread, { question, text, choose, skip, answers })'],
  ['approve pending', 'rp approve <thread> [--approval id] [--deny]', 'harness.approvePending(thread, { approval, deny })'],
  ['board', 'rp board [--limit N]', 'harness.board({ limit })'],
  ['search', 'rp search <kata>', 'harness.search(query)'],
  ['context', 'rp context <thread>', 'harness.context(thread)'],
  ['history', 'rp history <thread>', 'harness.history(thread)'],
  ['waiting', 'rp waiting <thread>', 'harness.waiting(thread)'],
  ['search_threads', 'rp backend search_threads query=<kata> [limit:=N]', 'harness.searchThreads(query, { limit })'],
  ['daily', 'rp backend daily', 'harness.daily()'],
  ['hosts', 'rp hosts', 'harness.hosts()'],
  ['target list', 'rp targets', 'harness.targets()'],
  ['target add', 'rp target add <nama> [--ssh S] [--socket S]', 'harness.addTarget(name, { ssh, socket })'],
  ['target remove', 'rp target remove <nama>', 'harness.removeTarget(name)'],
  ['daemon status', 'rp daemon status', 'harness.daemonStatus()'],
  ['exec', 'rp exec [--host H] [--stdin] -- <perintah...>', 'harness.exec({ host, stdin, timeoutSecs, command, input })'],
  ['skill', 'rp skill [--memory]', 'harness.skill({ memory })'],
  ['setup', 'rp setup <dest>', 'harness.setup(destination)'],
]);
