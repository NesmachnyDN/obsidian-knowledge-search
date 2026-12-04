import { FileSystemAdapter, Notice, TFile, type App } from 'obsidian';
import { ProbeController, type ProbeConfig } from '../controller';
import { Supervisor } from '../supervisor';
import { FIXTURE_PATH } from '../protocol';
import { ResultModal } from './probe-result-modal';

type ProbeHostPort = Readonly<{
  app(): App;
  unloaded(): boolean;
  legacyAdmitted(): boolean;
  preference(): ProbeConfig;
}>;

/** Host presentation of the synthetic probe; the existing controller owns execution. */
export class ProbeHost {
  private controller?: ProbeController;
  resultModal?: ResultModal;
  constructor(private readonly host: ProbeHostPort) {}
  initialize(): void {
    this.controller = new ProbeController(new Supervisor(), {
      status: (value) => {
        if (this.host.unloaded()) return;
        this.resultModal?.close();
        new Notice(`Synthetic probe: ${value}`);
      },
      result: (response) => {
        if (this.host.unloaded()) return;
        this.resultModal?.close();
        this.resultModal = new ResultModal(this.host.app(), response);
        this.resultModal.open();
      },
    });
  }
  async run(): Promise<void> {
    if (this.host.unloaded()) return;
    if (!this.host.legacyAdmitted()) {
      new Notice('Synthetic probe: SEARCH_SCOPE_RESTRICTED');
      return;
    }
    const adapter = this.host.app().vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      new Notice('Synthetic probe: UNSUPPORTED_FILESYSTEM');
      return;
    }
    await this.controller?.run(
      { ...this.host.preference() },
      {
        root: adapter.getBasePath(),
        verifyNote: () => {
          if (this.host.unloaded()) throw new Error('FIXTURE_REJECTED');
          const file = this.host.app().vault.getAbstractFileByPath(FIXTURE_PATH);
          if (!(file instanceof TFile)) throw new Error('FIXTURE_REJECTED');
          if (file.path !== FIXTURE_PATH) throw new Error('FIXTURE_REJECTED');
        },
      },
    );
  }
  cancel(): void {
    this.controller?.cancel();
  }
  capture() {
    return { probe: this.controller, modal: this.resultModal };
  }
  beginUnload(onError: () => void): void {
    void this.controller?.unload().catch(onError);
  }
  clearController(): void {
    this.controller = undefined;
  }
}
