/** Linux kernel-backed exclusive lock for host-private derived state. */
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { StandaloneError } from '../standalone/contracts';

const binary = '/usr/bin/flock';
const namePattern = /^[A-Za-z0-9._-]{1,64}$/u;
const safe = (s: Stats, uid: number) =>
  s.isFile() &&
  !s.isSymbolicLink() &&
  s.nlink === 1 &&
  s.uid === uid &&
  (s.mode & 0o077) === 0 &&
  s.size === 0;
const unavailable = (code: string): never => {
  throw new StandaloneError(code);
};
async function acquireDescriptor(fd: number): Promise<boolean> {
  // No shell, inherited environment, PATH lookup, or private input/output.
  return new Promise((resolve) => {
    let timedOut = false,
      failed = false;
    const child = spawn(binary, ['--exclusive', '--nonblock', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
      env: { PATH: '/usr/bin:/bin' },
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 1000);
    child.once('error', () => {
      failed = true;
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(!timedOut && !failed && code === 0);
    });
  });
}

/** The zero-byte lock inode is durable derived metadata.  Kernel ownership,
 * rather than file contents or timestamps, is released automatically on crash. */
export class PrivateKernelLock {
  private closed = false;
  private constructor(
    private readonly handle: FileHandle,
    private readonly uid: number,
    private readonly name: string,
    private readonly unavailableCode: string,
  ) {}
  static async acquire(
    dir: string,
    name: string,
    unavailableCode = 'INDEX_UNAVAILABLE',
  ): Promise<PrivateKernelLock> {
    const uid = process.getuid?.();
    if (
      process.platform !== 'linux' ||
      uid === undefined ||
      !namePattern.test(name) ||
      name === '.' ||
      name === '..'
    )
      return unavailable(unavailableCode);
    let handle: FileHandle | undefined;
    try {
      for (const path of ['/usr', '/usr/bin']) {
        const parent = await lstat(path);
        if (
          !parent.isDirectory() ||
          parent.isSymbolicLink() ||
          parent.uid !== 0 ||
          (parent.mode & 0o022) !== 0
        )
          return unavailable(unavailableCode);
      }
      const executable = await lstat(binary);
      if (
        !executable.isFile() ||
        executable.isSymbolicLink() ||
        executable.uid !== 0 ||
        (executable.mode & 0o022) !== 0 ||
        (await realpath(binary)) !== binary
      )
        return unavailable(unavailableCode);
      handle = await open(
        join(dir, name),
        constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        0o600,
      );
      const lock = new PrivateKernelLock(handle, uid, name, unavailableCode);
      await lock.assertCurrent(dir);
      if (!(await acquireDescriptor(handle.fd))) return unavailable(unavailableCode);
      await lock.assertCurrent(dir);
      handle = undefined;
      return lock;
    } catch {
      return unavailable(unavailableCode);
    } finally {
      await handle?.close();
    }
  }
  async assertCurrent(dir: string): Promise<void> {
    if (this.closed) return unavailable(this.unavailableCode);
    const opened = await this.handle.stat(),
      named = await lstat(join(dir, this.name));
    if (
      !safe(opened, this.uid) ||
      !safe(named, this.uid) ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino
    )
      return unavailable(this.unavailableCode);
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }
}
