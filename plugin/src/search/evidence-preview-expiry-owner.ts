export type ExpiryScheduler<Handle> = Readonly<{
  schedule(callback: () => void, delayMs: number): Handle;
  cancel(handle: Handle): void;
}>;

const nativeScheduler: ExpiryScheduler<ReturnType<typeof setTimeout>> = {
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: (handle) => clearTimeout(handle),
};

type ExpiryEntry<Value, Handle> = { readonly value: Value; handle?: Handle };

/** Owns exactly one cancellable expiry callback for each independent role. */
export class EvidencePreviewExpiryOwner<
  Role extends string,
  Value,
  Handle = ReturnType<typeof setTimeout>,
> {
  private readonly entries: Partial<Record<Role, ExpiryEntry<Value, Handle>>> = {};

  constructor(
    private readonly expire: (role: Role, value: Value) => void,
    private readonly scheduler: ExpiryScheduler<Handle> = nativeScheduler as ExpiryScheduler<Handle>,
  ) {}

  schedule(role: Role, value: Value, delayMs: number): void {
    this.cancel(role);
    const entry: ExpiryEntry<Value, Handle> = { value };
    this.entries[role] = entry;
    const handle = this.scheduler.schedule(() => {
      if (this.entries[role] !== entry) return;
      delete this.entries[role];
      this.expire(role, value);
    }, delayMs);
    if (this.entries[role] !== entry) this.scheduler.cancel(handle);
    else entry.handle = handle;
  }

  cancel(role: Role): boolean {
    const entry = this.entries[role];
    if (!entry) return false;
    delete this.entries[role];
    if (entry.handle !== undefined) this.scheduler.cancel(entry.handle);
    return true;
  }

  /** A defensive handle observation for targeted internal assertions only. */
  snapshot(): Readonly<Partial<Record<Role, Handle>>> {
    const handles: Partial<Record<Role, Handle>> = {};
    for (const [role, entry] of Object.entries(this.entries) as [
      Role,
      ExpiryEntry<Value, Handle>,
    ][]) {
      if (entry.handle !== undefined) handles[role] = entry.handle;
    }
    return Object.freeze(handles);
  }
}
