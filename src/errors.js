// Kode keluar yang sama dengan `river-pilot cli`, agar `rp` bisa dirantai di skrip.
export const EXIT = Object.freeze({
  OK: 0,
  FAIL: 1,
  NEEDS_YOU: 2,
  STILL_RUNNING: 3,
  USAGE: 64,
  UNREACHABLE: 69,
  REFUSED: 70,
});

export class RiverPilotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RiverPilotError';
  }
}

export class ExecutableNotFoundError extends RiverPilotError {
  constructor(message) {
    super(message);
    this.name = 'ExecutableNotFoundError';
  }
}

export class UsageError extends RiverPilotError {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}
