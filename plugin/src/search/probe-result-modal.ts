import { Modal, type App } from 'obsidian';
import { FIXTURE_PATH, type Response } from '../protocol';

export class ResultModal extends Modal {
  constructor(
    app: App,
    private readonly response: Response,
  ) {
    super(app);
  }
  onOpen(): void {
    const node = document.createElement('pre');
    const r = this.response;
    node.textContent = !r.ok
      ? `Probe error: ${r.error.code}`
      : r.evidence === null
        ? 'No matching evidence.'
        : `${r.evidence.excerpt}\n\n${FIXTURE_PATH}:${r.evidence.line}\nSHA-256: ${r.evidence.digest}\nRequest: ${r.id}`;
    this.contentEl.appendChild(node);
  }
  onClose(): void {
    this.contentEl.replaceChildren();
  }
}
