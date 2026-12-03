/**
 * Owns the one publishable Standalone source handle.  The host supplies all
 * effects; this neutral owner only reserves and retires the exact handle.
 */
export class StandaloneHostLifecycleOwner<
  Engine,
  Reader,
  Navigator extends { dispose(): void; drainDisposed(): Promise<void> },
  Exclusions,
> {
  private engine?: Engine;
  private reader?: Reader;
  private navigator?: Navigator;
  private pending?: { engine: Engine; reader: Reader };
  private exclusions?: Exclusions;
  private startup?: Promise<void>;
  private revision = 0;

  get standalone(): Engine | undefined {
    return this.engine;
  }

  get sourceReader(): Reader | undefined {
    return this.reader;
  }

  get sourceNavigator(): Navigator | undefined {
    return this.navigator;
  }

  replaceNavigator(navigator: Navigator | undefined): void {
    this.navigator = navigator;
  }

  matchingScopeId(
    current: (exclusions: Exclusions) => boolean,
    rootId: (reader: Reader) => string,
  ): string | undefined {
    const exclusions = this.exclusions;
    const reader = this.reader;
    return exclusions &&
      reader &&
      current(exclusions) &&
      this.exclusions === exclusions &&
      this.reader === reader
      ? rootId(reader)
      : undefined;
  }

  get nativeExclusions(): Exclusions | undefined {
    return this.exclusions;
  }

  get initializing(): Promise<void> | undefined {
    return this.startup;
  }

  get lifecycleRevision(): number {
    return this.revision;
  }

  invalidate(): number {
    return ++this.revision;
  }

  initialize(start: (revision: number) => Promise<void>, allowed: () => boolean): Promise<void> {
    if (this.startup) return this.startup;
    if (!allowed() || this.engine) return Promise.resolve();
    const revision = this.revision;
    this.startup = start(revision).finally(() => {
      this.startup = undefined;
    });
    return this.startup;
  }

  installExclusions(exclusions: Exclusions): void {
    this.exclusions = exclusions;
  }

  /** Reserve the pair before factory reentry; expose it only after exact commit. */
  adopt(engine: Engine, reader: Reader, factory: () => Navigator): Navigator | undefined {
    this.pending = { engine, reader };
    const navigator = factory();
    if (this.pending?.engine !== engine || this.pending.reader !== reader) {
      try {
        navigator.dispose();
      } finally {
        void navigator.drainDisposed().catch(() => {});
      }
      return undefined;
    }
    this.pending = undefined;
    this.engine = engine;
    this.reader = reader;
    this.navigator = navigator;
    return navigator;
  }

  /** Run composition effects only while the exact published pair remains current.
   * A scoped inventory is not full-domain lifecycle proof; do not open a second reader here. */
  startAdopted(
    engine: Engine,
    reader: Reader,
    factory: () => Navigator,
    current: () => boolean,
    effects: readonly (() => void)[],
    start: () => Promise<void>,
  ): Promise<void> | undefined {
    if (!this.adopt(engine, reader, factory)) return undefined;
    for (const effect of effects) {
      if (!current()) return undefined;
      effect();
    }
    return current() ? start() : undefined;
  }

  /** Atomically make the live handle unreachable before close callbacks run. */
  reserveRetirement(): {
    engine?: Engine;
    reader?: Reader;
    navigator?: Navigator;
    exclusions?: Exclusions;
  } {
    const retiring = {
      engine: this.engine ?? this.pending?.engine,
      reader: this.reader ?? this.pending?.reader,
      navigator: this.navigator,
      exclusions: this.exclusions,
    };
    this.engine = undefined;
    this.reader = undefined;
    this.navigator = undefined;
    this.pending = undefined;
    this.exclusions = undefined;
    return retiring;
  }
}
