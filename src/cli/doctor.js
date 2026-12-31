export async function runDoctor(client, harness) {
  const lines = [];
  const add = (ok, label, value, warn = false) => lines.push({ ok, warn, label, value });

  if (client.exe) add(true, 'executable', client.exe);
  else add(false, 'executable', 'river-pilot not found — set RP_EXE or the "exe" key in config');

  if (client.configWarning) add(false, 'config', client.configWarning, true);
  else add(true, 'config', client.configFile ? `${client.configFile}${client.configExists ? '' : ' (default, not written yet)'}` : 'default');

  if (!client.available) return { lines, ok: lines.every((line) => line.ok) };

  const daemon = await client.daemon(['status']);
  if (daemon.json) {
    add(true, 'daemon', `${daemon.json.running ? 'running' : 'stopped'} · pid ${daemon.json.pid ?? '-'} · ${daemon.json.version ?? '-'}`);
    add(Boolean(daemon.json.running), 'host', `${daemon.json.name ?? '-'} · ${daemon.json.host ?? '-'}`);
  } else {
    add(false, 'daemon', (daemon.stderr || 'cannot be reached').trim().split('\n')[0]);
  }

  const threads = await harness.threadList({});
  if (threads.ok && Array.isArray(threads.json)) {
    add(true, 'cli → daemon', `terhubung · ${threads.json.length} thread`);
    const chief = threads.json.find((thread) => thread.title === 'Chief of Staff');
    add(
      Boolean(chief),
      'Chief of Staff',
      chief ? `${chief.title} · ${chief.status} · ${String(chief.id).slice(0, 8)}` : 'no thread titled "Chief of Staff" (info only)',
      !chief,
    );
  } else {
    add(false, 'cli → daemon', (threads.stderr || 'failed').trim().split('\n')[0]);
  }

  const models = await harness.models();
  if (models.json?.models) add(models.json.models.length > 0, 'model', `${models.json.models.length} available · ${models.json.models[0]?.id ?? '-'}`);
  else add(false, 'model', (models.stderr || JSON.stringify(models.json) || 'failed').trim().split('\n')[0]);

  return { lines, ok: lines.every((line) => line.ok) };
}
