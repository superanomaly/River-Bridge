export function createLockTable() {
  const tails = new Map();

  function withLock(lockId, task) {
    const previous = tails.get(lockId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const quiet = next.catch(() => undefined);
    const tail = quiet.then(() => {
      if (tails.get(lockId) === tail) tails.delete(lockId);
    });
    tails.set(lockId, tail);
    return next;
  }

  function withLocks(ids, task) {
    const unique = [...new Set(ids.filter(Boolean))].sort();
    const run = (index) => (index >= unique.length ? task() : withLock(unique[index], () => run(index + 1)));
    return run(0);
  }

  return { withLock, withLocks };
}
