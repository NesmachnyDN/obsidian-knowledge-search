import { setImmediate } from 'node:timers';

/**
 * Owns the one physical local reader claim and its separate logical
 * publication fence. Callers retain their role-specific validation; this owner
 * only preserves the exact drain/release ordering shared by those callers.
 */
export class LocalReadSettlementOwner {
  private physical: Promise<unknown> | null = null;
  private logical: Promise<unknown> | null = null;

  busy(): boolean {
    return this.physical !== null || this.logical !== null;
  }

  state(): Readonly<{ physical: Promise<unknown> | null; logical: Promise<unknown> | null }> {
    return Object.freeze({ physical: this.physical, logical: this.logical });
  }

  reserve(
    physical: Promise<unknown>,
    observeBeforeRelease: () => boolean,
    afterDrain: () => void,
  ): void {
    this.physical = physical;
    const release = () => {
      // Observe native scope while this physical claim is still visible, so a
      // consumer queued by that observation cannot acquire the parser early.
      const live = observeBeforeRelease();
      if (this.physical !== physical) return;
      this.physical = null;
      if (live) afterDrain();
    };
    void physical.then(release, release);
  }

  settle<T>(
    physical: Promise<unknown>,
    outcome: Promise<T>,
    prepare: (value: T) => void,
    observePublication: (value: T) => void,
    confirm: (value: T) => void,
    normalize: (error: unknown) => unknown,
    observeBeforeRelease: () => boolean,
    afterDrain: () => void,
    afterSettlement: () => void,
  ): Promise<T> {
    this.reserve(physical, observeBeforeRelease, afterDrain);
    const logical = new Promise<T>((resolve, reject) => {
      const finish = (settled: { value: T } | { error: unknown }) => {
        // Drain callback-triggered microtasks before the terminal publication cut.
        setImmediate(() => {
          try {
            if ('error' in settled) reject(normalize(settled.error));
            else {
              observePublication(settled.value);
              confirm(settled.value);
              resolve(settled.value);
            }
          } catch (error) {
            reject(normalize(error));
          } finally {
            if (this.logical === logical) this.logical = null;
            queueMicrotask(afterSettlement);
          }
        });
      };
      void outcome.then(
        (value) => {
          try {
            prepare(value);
            finish({ value });
          } catch (error) {
            finish({ error });
          }
        },
        (error) => finish({ error }),
      );
    });
    this.logical = logical;
    return logical;
  }

  drain(): Promise<PromiseSettledResult<unknown>[]> {
    return Promise.allSettled([this.physical, this.logical]);
  }
}
