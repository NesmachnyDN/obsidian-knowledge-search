import {
  validatedSetupActions,
  type SettingsEditorState,
  type RuntimeSettingsDrafts,
} from './settings-setup-actions';
import type { NewMaterialRuleConfig, NewMaterialDecision } from '../ai/new-material-policy';
import type { EffectivePolicyConfig, EffectivePolicyDecision } from '../ai/effective-policy';
import { PolicySettingsEditor } from './settings-policy-editor';
import { GraphSettingsEditor } from './settings-graph-editor';
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { RetrievalStatus } from '../advanced/retrieval-manager';
import { PluginSettingTab, Setting, type App, type Plugin } from 'obsidian';
import {
  renderProviderSettings,
  refreshProviderOperationStatus,
  type AiDrafts,
  type OperationStatusReader,
} from '../ai/settings-ui';
import {
  applySettingsLayout,
  restoreSettingsFocus,
  t,
  heading,
  settingsDetails,
  settingsAlert as alert,
} from './settings-layout';
import { renderOverview, type BasicResponse } from './settings-status-sections';
import { renderIndexMaintenance } from './settings-index-maintenance';
import { renderDocumentSettings } from './settings-document-sections';
import { renderDiagnosticSettings } from './settings-diagnostic-sections';
import { topKDraft, type DraftResult } from './settings-draft';
import { type SearchSettings } from './settings';
import type { SearchStatus } from './status';

/** A task-based view over the one authoritative versioned SearchSettings model. */
export class SearchSettingsTab extends PluginSettingTab {
  private topKInput?: string;
  private markingViewEpoch = 0;
  private readonly policyEditor: PolicySettingsEditor;
  private readonly graphEditor: GraphSettingsEditor;
  private readonly runtimeDrafts: RuntimeSettingsDrafts = {};
  private readonly aiInputs: AiDrafts = {};
  private readonly openEditors = new Set<string>();
  private releaseProviderChecks?: () => void;

  constructor(
    app: App,
    plugin: Plugin,
    private readonly current: () => SearchSettings,
    private readonly patchSettings: (change: (s: SearchSettings) => void) => Promise<void>,
    private readonly purge: () => Promise<number>,
    private readonly health: () => AdvancedHealth,
    private readonly checkHealth: () => Promise<void>,
    private readonly ingestionStatus?: () => IngestionStatus,
    private readonly ingestActive?: () => Promise<void>,
    private readonly retrievalStatus?: () => RetrievalStatus,
    private readonly indexActive?: () => Promise<void>,
    private readonly openAdvanced?: () => void,
    private readonly cancelAdvanced?: () => Promise<void>,
    private readonly rebuildActive?: () => Promise<void>,
    private readonly searchStatus?: () => SearchStatus,
    private readonly lastBasic?: () => BasicResponse | undefined,
    private readonly aiOperationStatus?: OperationStatusReader,
    private readonly previewMarking?: (
      config: NewMaterialRuleConfig,
    ) => Promise<NewMaterialDecision>,
    private readonly previewEffective?: (
      config: EffectivePolicyConfig,
    ) => Promise<EffectivePolicyDecision>,
    private readonly cancelEffectivePreview?: () => void,
  ) {
    super(app, plugin);
    const editorPorts = {
      current: () => this.current(),
      epoch: () => this.markingViewEpoch,
      commit: (change: (settings: SearchSettings) => void, error: HTMLElement) =>
        this.commit(change, error),
      display: () => this.display(),
    };
    this.policyEditor = new PolicySettingsEditor({
      ...editorPorts,
      previewMarking: this.previewMarking ? (config) => this.previewMarking!(config) : undefined,
      previewEffective: this.previewEffective
        ? (config) => this.previewEffective!(config)
        : undefined,
      cancelEffectivePreview: () => this.cancelEffectivePreview?.(),
    });
    this.graphEditor = new GraphSettingsEditor(editorPorts);
    plugin.register(() => this.hide());
  }

  invalidateEffectivePreview(): void {
    this.policyEditor.invalidateEffectivePreview();
  }
  hide(): void {
    this.markingViewEpoch++;
    this.cancelEffectivePreview?.();
    this.policyEditor.clearPreview();
    this.releaseProviderChecks?.();
    this.releaseProviderChecks = undefined;
  }

  private async commit(change: (s: SearchSettings) => void, error: HTMLElement): Promise<boolean> {
    try {
      await this.patchSettings(change);
      error.textContent = '';
      return true;
    } catch {
      // No full redraw after failure; preserve the exact draft, focus and committed state.
      error.textContent = t('Could not save. Your unsaved draft is retained; retry or cancel.');
      return false;
    }
  }

  private setupDraftActions<T>(
    form: HTMLElement,
    name: string,
    key: string,
    error: HTMLElement,
    validate: () => DraftResult<T>,
    apply: (settings: SearchSettings, value: T) => void,
    discard: () => void,
  ): void {
    const actions = validatedSetupActions({
      validate,
      commit: (value) => this.commit((settings) => apply(settings, value), error),
      invalid: (message) => {
        error.textContent = t(message);
      },
      close: () => {
        discard();
        this.openEditors.delete(key);
        this.display(key);
      },
    });
    new Setting(form)
      .setName(t(name))
      .addButton((button) => button.setButtonText(t('Save setup')).onClick(actions.save))
      .addButton((button) => button.setButtonText(t('Cancel')).onClick(actions.cancel));
  }

  private showOverview(root: HTMLElement): void {
    renderOverview(root, {
      current: () => this.current(),
      searchStatus: () => this.searchStatus?.(),
      health: () => this.health(),
      ingestionStatus: () => this.ingestionStatus?.(),
    });
  }

  private showSearch(root: HTMLElement): void {
    const section = heading(root, 'Search & scope');
    section.createEl('p', {
      text: t(
        'Search respects excluded files and folders in Obsidian. Change the scope in Obsidian settings, not here.',
      ),
    });
    for (const [key, name, explanation] of [
      [
        'enabled',
        'Enable offline search',
        'Keep enabled for local search. Turning it off stops indexing and clears search results; original files remain unchanged.',
      ],
      [
        'paused',
        'Pause indexing',
        'Pause automatic index updates temporarily. Turn this off to catch up with changed files. Search still checks original files.',
      ],
      [
        'propertiesEnabled',
        'Enable typed Properties filters',
        'Use existing note properties, such as project, status or type, as search filters. Property values are not changed.',
      ],
    ] as const) {
      const status = alert(section);
      new Setting(section)
        .setName(t(name))
        .setDesc(t(explanation))
        .addToggle((toggle) => {
          toggle.toggleEl.setAttribute('aria-label', t(name));
          toggle.toggleEl.dataset.oksFocus = key;
          return toggle.setValue(this.current()[key]).onChange(async (value) => {
            if (
              !(await this.commit((settings) => {
                settings[key] = value;
              }, status))
            )
              toggle.setValue(this.current()[key]);
            else this.display(key);
          });
        });
    }
    this.topKInput ??= String(this.current().topK);
    const error = alert(section);
    new Setting(section)
      .setName(t('Results per search'))
      .setDesc(
        t('Limit the number of results shown per search (1–50). Save to apply the new limit.'),
      )
      .addText((text) => {
        text.inputEl.type = 'number';
        text.inputEl.setAttribute('aria-label', t('Results per search'));
        text.inputEl.dataset.oksFocus = 'top-k';
        text.inputEl.min = '1';
        text.inputEl.max = '50';
        text.setValue(this.topKInput!).onChange((value) => {
          this.topKInput = value;
          error.textContent = '';
        });
      });
    new Setting(section)
      .setName(t('Results draft'))
      .addButton((button) =>
        button.setButtonText(t('Save')).onClick(async () => {
          const result = topKDraft(this.topKInput!);
          if (!result.ok) {
            error.textContent = t(result.message);
            return;
          }
          if (
            await this.commit((settings) => {
              settings.topK = result.value;
            }, error)
          ) {
            this.topKInput = undefined;
            this.display('top-k');
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          this.topKInput = undefined;
          this.display('top-k');
        }),
      );
  }

  private runtimeEditorState(): SettingsEditorState {
    return {
      current: () => this.current(),
      drafts: this.runtimeDrafts,
      openEditors: this.openEditors,
      setupDraftActions: this.setupDraftActions.bind(this),
      redraw: () => this.display(),
    };
  }

  private showDocuments(root: HTMLElement): void {
    renderDocumentSettings(root, {
      ...this.runtimeEditorState(),
      ingestionStatus: () => this.ingestionStatus?.(),
      ingestActive: this.ingestActive ? () => this.ingestActive!() : undefined,
    });
  }

  private showIndex(root: HTMLElement): void {
    renderIndexMaintenance(root, {
      app: this.app,
      current: () => this.current(),
      searchStatus: () => this.searchStatus?.(),
      lastBasic: () => this.lastBasic?.(),
      retrievalStatus: () => this.retrievalStatus?.(),
      purge: this.purge,
      indexActive: this.indexActive,
      rebuildActive: this.rebuildActive,
      cancelAdvanced: this.cancelAdvanced,
      openAdvanced: this.openAdvanced ? () => this.openAdvanced?.() : undefined,
      redraw: () => this.display(),
      refreshReadOnly: () => this.refreshReadOnly(),
      openEditors: this.openEditors,
    });
  }

  private showExpert(root: HTMLElement): void {
    renderDiagnosticSettings(root, {
      ...this.runtimeEditorState(),
      health: () => this.health(),
      checkHealth: () => this.checkHealth(),
    });
  }

  /** Refresh only operational rows; never replace an editor that owns an unsaved draft. */
  private refreshReadOnly(): void {
    const root = this.containerEl;
    const restoreRefresh =
      (root.ownerDocument.activeElement as HTMLElement | null)?.dataset.oksFocus === 'refresh';
    const redraw = (label: string, render: () => void): void => {
      const old = [...root.children].find((child) => child.getAttribute('aria-label') === t(label));
      if (!old) return;
      const following = old.nextSibling;
      old.remove();
      render();
      const fresh = root.lastElementChild;
      if (fresh && following) root.insertBefore(fresh, following);
    };
    redraw('Overview', () => this.showOverview(root));
    redraw('Index & maintenance', () => this.showIndex(root));
    refreshProviderOperationStatus(root, this.aiOperationStatus);
    if (restoreRefresh) restoreSettingsFocus(root, 'refresh');
  }

  display(focusKey?: string): void {
    this.hide();
    const root = this.containerEl;
    root.replaceChildren();
    applySettingsLayout(root, true);
    root.createEl('h2', { text: 'Knowledge Search' });
    const expert = this.current().presentationMode === 'expert';
    const modeError = alert(root);
    new Setting(root)
      .setName(t('Settings view'))
      .setDesc(
        t(
          'Basic shows everyday settings. Expert also shows technical parameters and diagnostics. Switching views changes only what is displayed.',
        ),
      )
      .addDropdown((dropdown) => {
        dropdown.selectEl.setAttribute('aria-label', t('Settings view'));
        dropdown.selectEl.dataset.oksFocus = 'view';
        return dropdown
          .addOption('basic', t('Basic'))
          .addOption('expert', t('Expert'))
          .setValue(expert ? 'expert' : 'basic')
          .onChange(async (value) => {
            if (
              await this.commit((settings) => {
                settings.presentationMode = value as SearchSettings['presentationMode'];
              }, modeError)
            )
              this.display('view');
            else dropdown.setValue(this.current().presentationMode);
          });
      });
    this.showOverview(root);
    this.showSearch(root);
    this.showDocuments(root);
    this.showIndex(root);
    const ai = heading(root, 'AI capabilities (optional)');
    ai.createEl('p', {
      text: t(
        'Use AI only if you need search by meaning, result ranking or answers. Configure each task separately: enter service address and model, check the connection where available, then save. Sending note content always requires permission.',
      ),
    });
    if (this.current().attachments?.enabled)
      ai.createEl('p', {
        text: t(
          'AI operations are unavailable while document search is enabled. To use AI with Markdown, turn off document search first. Saved AI connections are kept.',
        ),
      });
    this.releaseProviderChecks = renderProviderSettings(
      ai,
      this.app,
      this.current().ai,
      this.aiInputs,
      this.openEditors,
      expert,
      (role, preference) =>
        this.patchSettings((settings) => {
          settings.ai[role] = preference;
        }),
      (focusKey) => this.display(focusKey),
      this.aiOperationStatus,
    );
    const policy = settingsDetails(
      root,
      this.openEditors,
      'processing-policy',
      'AI access rules',
      'These rules limit which notes can be used by AI. Change them only if you manage access policy.',
    );
    this.policyEditor.showEffectivePolicy(policy);
    if (!this.current().effectivePolicy) this.policyEditor.showMarkingRules(policy);
    if (expert) {
      this.graphEditor.render(root);
      this.showExpert(root);
    }
    if (focusKey) restoreSettingsFocus(root, focusKey);
  }
}
