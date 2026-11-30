import { BOUNDS, hash, isDigest, StandaloneError, validPath, validDocumentPath, type EvidenceHit } from '../standalone/contracts';
import type { SourceProvider } from '../standalone/source';

export type Position = { line: number; ch: number };
export type VerifiedSpan = { text: string; from: Position; to: Position };
/** Pure validation of original raw bytes, Unicode codepoints and physical lines. */
export function verifySpan(hit: EvidenceHit, bytes: Uint8Array): VerifiedSpan {
  const reject = (): never => { throw new StandaloneError('NAVIGATION_REJECTED'); };
  if (!validPath(hit.sourceId) || !isDigest(hit.sourceSha256) || bytes.length > BOUNDS.fileBytes
    || hash(bytes) !== hit.sourceSha256 || !Array.isArray(hit.sourceLocators) || hit.sourceLocators.length !== 1
    || typeof hit.originalExcerpt !== 'string') return reject();
  const loc = hit.sourceLocators[0]!;
  if (!loc || loc.locatorKind !== 'markdown' || loc.sourceVersion !== hit.sourceSha256
    || !['byteStart','byteEnd','charStart','charEnd','lineStart','lineEnd','blockOrder'].every(k =>
      Number.isSafeInteger(loc[k as keyof typeof loc]) && Number(loc[k as keyof typeof loc]) >= 0)
    || loc.byteEnd <= loc.byteStart || loc.byteEnd > bytes.length || loc.charEnd <= loc.charStart
    || loc.lineStart < 1 || loc.lineEnd !== loc.lineStart) return reject();
  try {
    const decode = (b: Uint8Array): string => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
    const text = decode(bytes), prefix = decode(bytes.subarray(0, loc.byteStart));
    const excerpt = decode(bytes.subarray(loc.byteStart, loc.byteEnd));
    const lines = text.split(/\r\n|\r|\n/);
    if (excerpt !== hit.originalExcerpt || [...prefix].length !== loc.charStart
      || [...excerpt].length !== loc.charEnd - loc.charStart || /[\r\n]/.test(excerpt)
      || prefix.split(/\r\n|\r|\n/).length !== loc.lineStart
      || lines[loc.lineStart - 1] !== excerpt || (prefix !== '' && !/[\r\n]$/.test(prefix))) return reject();
    return { text, from: { line: loc.lineStart - 1, ch: 0 }, to: { line: loc.lineEnd - 1, ch: excerpt.length } };
  } catch { return reject(); }
}
/** Trusted, operation-local authority, not a provider or disclosure capability. */
export type NavigationAuthority = Readonly<{current():void; verify():Promise<void>}>;
export interface NavigationPort<File> {
  exact(path: string): File | null;
  openAttachment?(file:File,guard:()=>void):Promise<void>;
  open(file: File, guard: () => void): Promise<{ text(): string; select(from: Position, to: Position, guard: () => void): void }>;
}
export class SourceNavigator<File> {
  private revision = 0;
  private disposed = false;
  // Logical revocation does not settle a submitted read or host openFile.
  // One owner-local drain covers all superseded operations without queuing
  // navigation or making ordinary Basic retrieval wait for it.
  private physical?: {count: number; drain: Promise<void>; finish: () => void};
  constructor(private readonly provider: Pick<SourceProvider, 'read'>, private readonly port: NavigationPort<File>,
    private readonly sharedFence: () => boolean = () => false,
    private readonly basicFence: () => boolean = sharedFence,
    private readonly verifyAttachment?: (hit:EvidenceHit)=>Promise<void>) {}
  invalidate(): void { this.revision++; }
  dispose(): void { this.disposed = true; this.invalidate(); }
  /** Only a sealed owner can promise that no new work will join this drain. */
  drainDisposed(): Promise<void> {
    if (!this.disposed) return Promise.reject(new StandaloneError('LIFECYCLE_INVALID'));
    return this.physical?.drain ?? Promise.resolve();
  }
  open(hit: EvidenceHit, authority?: NavigationAuthority): Promise<void> {
    return this.openTracked(hit, this.sharedFence, authority);
  }
  // The lexical result route uses the same exact-original and editor checks;
  // Graph, retained history and other callers retain the strict shared fence.
  openBasic(hit: EvidenceHit): Promise<void> {
    return this.openTracked(hit, this.basicFence, undefined, true);
  }
  private openTracked(hit: EvidenceHit, fence: () => boolean, authority?: NavigationAuthority, basic=false): Promise<void> {
    if (this.disposed) return Promise.reject(new StandaloneError('NAVIGATION_REJECTED'));
    // Reserve before any fence, native accessor or authority callback can reenter.
    if (!this.physical) {
      let finish!: () => void;
      const drain = new Promise<void>(resolve => { finish = resolve; });
      this.physical = {count: 0, drain, finish};
    }
    const slot = this.physical;
    slot.count++;
    return this.openVerified(hit, fence, authority,basic).finally(() => {
      if (--slot.count === 0) {
        if (this.physical === slot) this.physical = undefined;
        slot.finish();
      }
    });
  }
  private async openVerified(hit: EvidenceHit, fence: () => boolean, authority?: NavigationAuthority, basic=false): Promise<void> {
    if (this.disposed || fence()) throw new StandaloneError('NAVIGATION_REJECTED');
    authority?.current();
    // Snapshot caller-owned evidence before crossing an asynchronous boundary.
    const value = structuredClone(hit);
    const revision = ++this.revision;
    const native=basic&&value.sourceLocators?.length===1&&value.sourceLocators[0]?.locatorKind!=='markdown'
      &&!!value.sourceFormat&&validDocumentPath(value.sourceId)&&!validPath(value.sourceId);
    const file = (native||validPath(value.sourceId)) ? this.port.exact(value.sourceId) : null;
    const current = (): boolean => !this.disposed && !fence() && revision === this.revision;
    const guard = (): void => {
      if (!file || !current() || this.port.exact(value.sourceId) !== file || !current())
        throw new StandaloneError('NAVIGATION_REJECTED');
      if (!authority) return;
      authority.current();
      if (!current() || this.port.exact(value.sourceId) !== file || !current())
        throw new StandaloneError('NAVIGATION_REJECTED');
    };
    if(native){
      if(!this.verifyAttachment||!this.port.openAttachment)throw new StandaloneError('NAVIGATION_REJECTED');
      const verify=async()=>{guard();await this.verifyAttachment!(value);guard();};
      await verify();guard();
      await this.port.openAttachment(file!,guard);guard();
      await verify();guard();
      return;
    }
    const read = async (): Promise<VerifiedSpan> => {
      guard();
      const bytes = await this.provider.read(value.sourceId);
      guard();
      return verifySpan(value, bytes);
    };
    await read(); guard();
    if (authority) { await authority.verify(); guard(); }
    // Fresh read immediately before open; no async action between guard and open.
    await read(); guard();
    const editor = await this.port.open(file!, guard); guard();
    if (authority) { await authority.verify(); guard(); }
    const span = await read(); guard();
    // Obsidian editors normalize line endings. Unsaved edits still revoke selection.
    if (editor.text().replace(/\r\n|\r/g, '\n') !== span.text.replace(/\r\n|\r/g, '\n'))
      throw new StandaloneError('NAVIGATION_REJECTED');
    guard();
    editor.select(span.from, span.to, guard);
    if (authority) guard();
  }
}
