import { commitCurrentDraft } from './settings-setup-actions';
import { Setting } from 'obsidian';
import { t, heading, settingsAlert as alert } from './settings-layout';
import { configuredGraph, parseGraphDraft } from './graph-settings';
import type { SearchSettings } from './settings';

type GraphEditorPorts = {
  current: () => SearchSettings;
  epoch: () => number;
  commit: (change: (settings: SearchSettings) => void, error: HTMLElement) => Promise<boolean>;
  display: () => void;
};

/** Own the graph mapping draft independently of the policy editor. */
export class GraphSettingsEditor {
  private graphDraft?: string;

  constructor(private readonly ports: GraphEditorPorts) {}

  render(root: HTMLElement): void {
    const section = heading(root, 'Local knowledge graph');
    const pref = this.ports.current().graph;
    new Setting(section)
      .setName(t('Graph mapping state'))
      .setDesc(
        t(
          pref?.state === 'configured'
            ? 'Graph mapping saved. Open graph search to use it.'
            : pref?.state === 'invalid'
              ? 'Invalid graph mapping; graph disabled.'
              : 'Graph disabled.',
        ),
      );
    const mapping = configuredGraph(pref);
    this.graphDraft ??= JSON.stringify(
      mapping ?? { schemaVersion: 'oks-06b-mapping-v1', rules: [] },
    );
    const error = alert(section),
      epoch = this.ports.epoch();
    let revision = 0,
      saving = false;
    new Setting(section)
      .setName(t('Graph mapping (JSON)'))
      .setDesc(
        t(
          'Map existing note properties and links to graph relations in JSON. Saving does not modify notes or automatically expand searches.',
        ),
      )
      .addTextArea((text) => {
        text.inputEl.setAttribute('aria-label', t('Graph mapping (JSON)'));
        text.inputEl.rows = 8;
        text.inputEl.maxLength = 16 * 1024;
        return text.setValue(this.graphDraft!).onChange((value) => {
          this.graphDraft = value;
          revision++;
          error.textContent = '';
        });
      });
    const close = () => {
      this.graphDraft = undefined;
      this.ports.display();
    };
    const persist = async (graph: NonNullable<SearchSettings['graph']>) => {
      const started = revision;
      saving = true;
      try {
        await commitCurrentDraft(
          this.ports.commit,
          (settings) => {
            settings.graph = graph;
          },
          error,
          () => this.ports.epoch() === epoch && revision === started,
          close,
        );
      } finally {
        saving = false;
      }
    };
    new Setting(section)
      .setName(t('Graph mapping actions'))
      .addButton((button) =>
        button.setButtonText(t('Save mapping')).onClick(async () => {
          if (saving || this.ports.epoch() !== epoch) return;
          const value = parseGraphDraft(this.graphDraft ?? '');
          if (!value) {
            error.textContent = t('Invalid graph mapping.');
            return;
          }
          await persist({ state: 'configured', mapping: value });
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Disable graph')).onClick(async () => {
          if (saving || this.ports.epoch() !== epoch) return;
          await persist({ state: 'disabled' });
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          if (saving || this.ports.epoch() !== epoch) return;
          close();
        }),
      );
  }
}
