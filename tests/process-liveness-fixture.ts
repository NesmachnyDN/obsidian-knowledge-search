import { readFile } from 'node:fs/promises';

// Whole-group assertions distinguish living children from Linux zombies
// awaiting an unrelated init reaper; no surviving runnable descendant is accepted.
export async function running(pid: number): Promise<boolean> {
  try {
    const raw = await readFile('/proc/' + pid + '/stat', 'utf8');
    const state = raw
      .slice(raw.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/)[0];
    return state !== 'Z' && state !== 'X';
  } catch (error) {
    // Linux procfs may return ESRCH after opening stat if the process exits
    // before the read. Both ESRCH and ENOENT prove this PID is absent.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ESRCH') return false;
    throw error;
  }
}
