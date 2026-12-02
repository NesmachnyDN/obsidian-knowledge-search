export type ObserverListener = () => void;
export type ObserverChannel = 'lifecycle' | 'evidence';

type LifecycleNotification = {
  revision: number;
  final: boolean;
  listeners: ObserverListener[];
};

/**
 * Owns the bounded, synchronous observer protocol for one controller.
 * The controller supplies authority and state predicates; this class never
 * publishes or consumes retirement reservations.
 */
export class ObserverDispatcher {
  private readonly lifecycleListeners = new Set<ObserverListener>();
  private readonly evidenceListeners = new Set<ObserverListener>();
  private readonly quarantined = new WeakSet<ObserverListener>();
  private lifecyclePending?: LifecycleNotification;
  private evidencePending?: number;
  private pendingExpiryNotification?: object;
  private previewNotificationDeferred = false;
  private dispatching = false;
  private deliveringLifecycle = false;
  private version = 0;
  private waveAdditions = 0;

  constructor(
    private readonly hooks: Readonly<{
      disposed(): boolean;
      revision(): number;
      canStartDrain(): boolean;
      canContinueDrain(): boolean;
      previewReading(): boolean;
      lifecycleCurrent(revision: number, final: boolean): boolean;
      evidenceCurrent(revision: number): boolean;
      refreshPolicyPreviews(): void;
      reportRejected(reason: 'quarantined' | 'registration-budget'): void;
      reportQuarantined(reason: 'mutation-budget' | 'exception'): void;
      settled(): void;
      pump(): void;
    }>,
  ) {}

  get notifying(): boolean {
    return this.dispatching;
  }
  get deliveringLifecycleNotification(): boolean {
    return this.deliveringLifecycle;
  }
  get notificationVersion(): number {
    return this.version;
  }
  get hasLifecyclePending(): boolean {
    return !!this.lifecyclePending;
  }
  get lifecycleFinal(): boolean | undefined {
    return this.lifecyclePending?.final;
  }
  get hasPending(): boolean {
    return !!this.lifecyclePending || this.evidencePending !== undefined;
  }

  subscribe(
    channel: ObserverChannel,
    listener: ObserverListener,
    sharedTransition: boolean,
  ): () => void {
    if (this.hooks.disposed()) return () => {};
    if (this.quarantined.has(listener)) {
      this.hooks.reportRejected('quarantined');
      return () => {};
    }
    const listeners = this.listeners(channel);
    if (!listeners.has(listener)) {
      if ((this.dispatching || sharedTransition) && this.waveAdditions >= 32) {
        this.hooks.reportRejected('registration-budget');
        return () => {};
      }
      listeners.add(listener);
      if (this.dispatching || sharedTransition) {
        this.waveAdditions++;
        this.version++;
        if (channel === 'lifecycle') this.queueLifecycle();
        else this.queueEvidence();
      }
    }
    return () => {
      listeners.delete(listener);
    };
  }

  queueLifecycle(): void {
    this.lifecyclePending = {
      revision: this.hooks.revision(),
      final: this.hooks.disposed(),
      listeners: [...this.lifecycleListeners],
    };
  }

  queueEvidence(): void {
    this.evidencePending = this.hooks.revision();
  }

  emitEvidence(): void {
    this.pendingExpiryNotification = undefined;
    if (this.hooks.disposed()) return;
    this.queueEvidence();
    this.version++;
    this.drain();
  }

  notifyExpiry(): void {
    if (this.hooks.disposed()) return;
    if (this.dispatching) {
      this.emitEvidence();
      return;
    }
    if (this.pendingExpiryNotification) return;
    const notification = {};
    this.pendingExpiryNotification = notification;
    queueMicrotask(() => {
      if (!this.hooks.disposed() && this.pendingExpiryNotification === notification)
        this.emitEvidence();
    });
  }

  cancelExpiry(): void {
    this.pendingExpiryNotification = undefined;
  }
  resetWaveIfIdle(): void {
    if (!this.dispatching) this.waveAdditions = 0;
  }
  incrementVersion(): void {
    this.version++;
  }
  clearEvidence(): void {
    this.pendingExpiryNotification = undefined;
    this.evidencePending = undefined;
    this.evidenceListeners.clear();
  }
  clearPending(): void {
    this.lifecyclePending = undefined;
    this.evidencePending = undefined;
  }
  clearMembership(): void {
    this.lifecycleListeners.clear();
    this.evidenceListeners.clear();
  }

  drain(continueWave = false): void {
    if (this.dispatching || !this.hooks.canStartDrain()) return;
    if (this.deferForPreview(continueWave)) return;
    this.dispatching = true;
    if (!continueWave) this.waveAdditions = 0;
    const mutations = new Map<ObserverListener, number>();
    try {
      this.deliverPending(mutations);
    } finally {
      this.dispatching = false;
      this.hooks.settled();
    }
    this.hooks.pump();
  }

  private deferForPreview(continueWave: boolean): boolean {
    if (!this.hooks.previewReading()) return false;
    if (!this.previewNotificationDeferred) {
      this.previewNotificationDeferred = true;
      queueMicrotask(() => {
        this.previewNotificationDeferred = false;
        this.drain(continueWave);
      });
    }
    return true;
  }

  private deliverPending(mutations: Map<ObserverListener, number>): void {
    while (this.hasPending && this.hooks.canContinueDrain()) {
      const lifecycle = this.lifecyclePending;
      const revision = this.evidencePending;
      const evidence = revision === undefined ? [] : [...this.evidenceListeners];
      this.lifecyclePending = undefined;
      this.evidencePending = undefined;
      this.deliverLifecycle(lifecycle, mutations);
      this.deliverEvidence(revision, evidence, mutations);
    }
  }

  private deliverLifecycle(
    lifecycle: LifecycleNotification | undefined,
    mutations: Map<ObserverListener, number>,
  ): void {
    this.deliveringLifecycle = !!lifecycle;
    try {
      for (const listener of lifecycle?.listeners ?? []) {
        this.hooks.refreshPolicyPreviews();
        if (!this.hooks.lifecycleCurrent(lifecycle!.revision, lifecycle!.final)) break;
        if (this.lifecycleListeners.has(listener)) this.deliver(listener, mutations);
      }
    } finally {
      this.deliveringLifecycle = false;
    }
  }

  private deliverEvidence(
    revision: number | undefined,
    evidence: ObserverListener[],
    mutations: Map<ObserverListener, number>,
  ): void {
    for (const listener of evidence) {
      this.hooks.refreshPolicyPreviews();
      if (!this.hooks.evidenceCurrent(revision!)) break;
      if (this.evidenceListeners.has(listener)) this.deliver(listener, mutations);
    }
  }

  private deliver(listener: ObserverListener, mutations: Map<ObserverListener, number>): void {
    if (this.quarantined.has(listener)) return;
    const before = this.version;
    try {
      listener();
    } catch {
      this.quarantine(listener, 'exception');
      return;
    }
    if (before === this.version) return;
    const count = (mutations.get(listener) ?? 0) + 1;
    mutations.set(listener, count);
    if (count >= 16) this.quarantine(listener, 'mutation-budget');
  }

  private listeners(channel: ObserverChannel): Set<ObserverListener> {
    return channel === 'lifecycle' ? this.lifecycleListeners : this.evidenceListeners;
  }

  private quarantine(listener: ObserverListener, reason: 'mutation-budget' | 'exception'): void {
    this.quarantined.add(listener);
    this.lifecycleListeners.delete(listener);
    this.evidenceListeners.delete(listener);
    this.hooks.reportQuarantined(reason);
  }
}
