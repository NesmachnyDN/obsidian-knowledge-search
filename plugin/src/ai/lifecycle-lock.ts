/** Optional Linux kernel lock for the private lifecycle authority directory. */
import { StandaloneError } from '../standalone/contracts';
import { PrivateKernelLock } from '../advanced/private-kernel-lock';

export const ledgerUnavailable = (): never => {
  throw new StandaloneError('LIFECYCLE_LEDGER_UNAVAILABLE');
};
export const lifecycleLockName = 'LOCK';
export class LifecycleLock {
  private constructor(private readonly lock: PrivateKernelLock) {}
  static async acquire(dir: string): Promise<LifecycleLock> {
    try {
      return new LifecycleLock(
        await PrivateKernelLock.acquire(dir, lifecycleLockName, 'LIFECYCLE_LEDGER_UNAVAILABLE'),
      );
    } catch {
      return ledgerUnavailable();
    }
  }
  async assertCurrent(dir: string): Promise<void> {
    try {
      await this.lock.assertCurrent(dir);
    } catch {
      return ledgerUnavailable();
    }
  }
  async close(): Promise<void> {
    await this.lock.close();
  }
}
