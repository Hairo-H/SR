/** Normalize independently collected execution evidence; no claim is verification without exit code. */
export function verificationEvidence({ command, exitCode, stdout = '', stderr = '', timestamp = new Date().toISOString() }) {
  if (typeof command !== 'string' || command === '') throw new TypeError('Verification needs a command');
  return { command, exitCode: Number(exitCode), stdout, stderr, timestamp, passed: Number(exitCode) === 0 };
}
