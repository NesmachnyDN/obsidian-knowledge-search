import {
  validatedSetupActions,
  type SettingsEditorState,
  type RuntimeSettingsDrafts,
} from './settings-setup-actions';
import {
  defaultMarkingRules,
  validNewMaterialRuleConfig,
  MAX_RULE_CONFIG_BYTES,
  type NewMaterialRuleConfig,
  type MarkAction,
  type NewMaterialDecision,
} from '../ai/new-material-policy';
import {
  defaultEffectivePolicyConfig,
  validEffectivePolicyConfig,
  MAX_EFFECTIVE_POLICY_CONFIG_BYTES,
  type EffectivePolicyConfig,
  type EffectivePolicyDecision,
} from '../ai/effective-policy';
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { RetrievalStatus } from '../advanced/retrieval-manager';
import { PluginSettingTab, Setting, getLanguage, type App, type Plugin } from 'obsidian';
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
  f,
  heading,
  settingsAlert as alert,
} from './settings-layout';
import { renderOverview, type BasicResponse } from './settings-status-sections';
import { renderIndexMaintenance } from './settings-index-maintenance';
import { renderDocumentSettings } from './settings-document-sections';
import { renderDiagnosticSettings } from './settings-diagnostic-sections';
import { topKDraft, type DraftResult } from './settings-draft';
import { type SearchSettings } from './settings';
import { configuredGraph, parseGraphDraft } from './graph-settings';
import type { SearchStatus } from './status';

/** A task-based view over the one authoritative versioned SearchSettings model. */
export class SearchSettingsTab extends PluginSettingTab {
  private topKInput?: string;
  private markingDraft?: { defaultAction: MarkAction; rules: string };
  private markingViewEpoch = 0;
  private effectiveDraft?: string;
  private clearEffectivePreview?: () => void;
  private graphDraft?: string;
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
    plugin.register(() => this.hide());
  }

  invalidateEffectivePreview(): void {
    this.clearEffectivePreview?.();
  }
  hide(): void {
    this.markingViewEpoch++;
    this.cancelEffectivePreview?.();
    this.clearEffectivePreview = undefined;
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
      error.textContent = t('Could not save. The unsaved draft is retained; retry or cancel.');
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
    for (const [key, name, explanation] of [
      [
        'enabled',
        'Enable offline search',
        'Disable to stop indexing and clear results. Original notes remain untouched.',
      ],
      [
        'paused',
        'Pause indexing',
        'Resume to reconcile source changes. Evidence is always verified.',
      ],
      [
        'propertiesEnabled',
        'Enable typed Properties filters',
        'Explicit typed filtering in the search view.',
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
      .setDesc(t('Whole number between 1 and 50. Applied only when Save is selected.'))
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

  private showEffectivePolicy(root: HTMLElement): void {
    const section = heading(root, 'Read-only processing policy');
    const saved = this.current().effectivePolicy;
    section.createEl('p', {
      text: t(
        saved
          ? 'Read-only policy configured. Provider authorization is separate.'
          : 'Read-only policy not configured.',
      ),
    });
    section.createEl('p', {
      text: t(
        'Saving replaces legacy marking rules. No automatic migration, note writes, lifecycle enrollment or provider authorization.',
      ),
    });
    this.effectiveDraft ??= JSON.stringify(saved ?? defaultEffectivePolicyConfig(), null, 2);
    const error = alert(section),
      result = section.createEl('p'),
      epoch = this.markingViewEpoch;
    result.setAttribute('aria-live', 'polite');
    let revision = 0,
      previewRevision = 0,
      saving = false;
    this.clearEffectivePreview = () => {
      previewRevision++;
      result.textContent = '';
    };
    const parsed = (): EffectivePolicyConfig | null => {
      try {
        if (Buffer.byteLength(this.effectiveDraft!) > MAX_EFFECTIVE_POLICY_CONFIG_BYTES)
          return null;
        const config: unknown = JSON.parse(this.effectiveDraft!);
        return validEffectivePolicyConfig(config) ? config : null;
      } catch {
        return null;
      }
    };
    new Setting(section)
      .setName(t('Effective policy (JSON)'))
      .setDesc(
        t(
          'Verified absent is denied by default. Private and restrictive rules override eligible. Unknown origin denies origin-dependent rules.',
        ),
      )
      .addTextArea((text) => {
        text.inputEl.setAttribute('aria-label', t('Effective policy (JSON)'));
        text.inputEl.rows = 8;
        text.inputEl.maxLength = MAX_EFFECTIVE_POLICY_CONFIG_BYTES;
        return text.setValue(this.effectiveDraft!).onChange((value) => {
          this.effectiveDraft = value;
          revision++;
          this.cancelEffectivePreview?.();
          this.invalidateEffectivePreview();
        });
      });
    new Setting(section)
      .setName(t('Local rule actions'))
      .addButton((button) =>
        button.setButtonText(t('Preview active note')).onClick(async () => {
          if (saving || this.markingViewEpoch !== epoch) return;
          const config = parsed();
          if (!config || !this.previewEffective) {
            error.textContent = t('Invalid or unavailable effective policy.');
            return;
          }
          const started = ++previewRevision;
          error.textContent = '';
          result.textContent = t('Checking local original…');
          try {
            const decision = await this.previewEffective(config);
            if (this.markingViewEpoch !== epoch || previewRevision !== started) return;
            result.textContent = f(
              'Decision: {decision}; reason: {reason}. No provider authorization.',
              {
                decision: t(decision.decision === 'eligible' ? 'Eligible' : 'Denied'),
                reason: decision.reason,
              },
            );
          } catch {
            if (this.markingViewEpoch === epoch && previewRevision === started)
              result.textContent = t('Local preview unavailable.');
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Save read-only policy')).onClick(async () => {
          if (saving || this.markingViewEpoch !== epoch) return;
          const config = parsed();
          if (!config) {
            error.textContent = t('Invalid or unavailable effective policy.');
            return;
          }
          saving = true;
          const started = ++revision;
          this.cancelEffectivePreview?.();
          this.invalidateEffectivePreview();
          try {
            if (
              (await this.commit((settings) => {
                delete settings.markingRules;
                settings.effectivePolicy = structuredClone(config);
              }, error)) &&
              this.markingViewEpoch === epoch &&
              revision === started
            ) {
              this.effectiveDraft = undefined;
              this.markingDraft = undefined;
              this.display();
            }
          } finally {
            saving = false;
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Disable read-only policy')).onClick(async () => {
          if (saving || this.markingViewEpoch !== epoch || !saved) return;
          saving = true;
          const started = ++revision;
          this.cancelEffectivePreview?.();
          this.invalidateEffectivePreview();
          try {
            if (
              (await this.commit((settings) => {
                delete settings.effectivePolicy;
              }, error)) &&
              this.markingViewEpoch === epoch &&
              revision === started
            ) {
              this.effectiveDraft = undefined;
              this.display();
            }
          } finally {
            saving = false;
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          if (saving || this.markingViewEpoch !== epoch) return;
          this.effectiveDraft = undefined;
          this.display();
        }),
      );
  }

  private showMarkingRules(root: HTMLElement): void {
    const section = heading(root, 'New-material processing rules');
    section.createEl('p', {
      text: t(
        'Local dry run only. No note writes or provider authorization. Unknown lifecycle or provenance blocks external processing.',
      ),
    });
    const saved = this.current().markingRules ?? defaultMarkingRules();
    const draft = (this.markingDraft ??= {
      defaultAction: saved.defaultAction,
      rules: JSON.stringify(saved.rules, null, 2),
    });
    const error = alert(section),
      result = section.createEl('p');
    result.setAttribute('aria-live', 'polite');
    const epoch = this.markingViewEpoch;
    let draftRevision = 0;
    const changed = () => {
      draftRevision++;
      result.textContent = '';
    };
    const parsed = (): NewMaterialRuleConfig | null => {
      try {
        if (Buffer.byteLength(draft.rules) > MAX_RULE_CONFIG_BYTES) return null;
        const value = {
          ...defaultMarkingRules(),
          defaultAction: draft.defaultAction,
          rules: JSON.parse(draft.rules),
        };
        return validNewMaterialRuleConfig(value) ? value : null;
      } catch {
        return null;
      }
    };
    new Setting(section).setName(t('Default marking action')).addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute('aria-label', t('Default marking action'));
      return dropdown
        .addOption('leave-absent', t('Leave absent'))
        .addOption('set-external', t('Set external'))
        .addOption('set-private', t('Set private'))
        .setValue(draft.defaultAction)
        .onChange((value) => {
          draft.defaultAction = value as MarkAction;
          changed();
        });
    });
    new Setting(section)
      .setName(t('Ordered rules (JSON)'))
      .setDesc(
        t(
          'Conditions: folderSegments, importChannel, type, template, tags, properties. Private overrides external.',
        ),
      )
      .addTextArea((text) => {
        text.inputEl.setAttribute('aria-label', t('Ordered rules (JSON)'));
        text.inputEl.rows = 8;
        text.inputEl.maxLength = MAX_RULE_CONFIG_BYTES;
        return text.setValue(draft.rules).onChange((value) => {
          draft.rules = value;
          changed();
        });
      });
    new Setting(section)
      .setName(t('Local rule actions'))
      .addButton((button) =>
        button.setButtonText(t('Preview active note')).onClick(async () => {
          const config = parsed();
          if (!config || !this.previewMarking) {
            error.textContent = t('Invalid or unavailable marking rules.');
            return;
          }
          const revision = ++draftRevision;
          error.textContent = '';
          result.textContent = t('Checking local original…');
          try {
            const decision = await this.previewMarking(config);
            if (this.markingViewEpoch !== epoch || draftRevision !== revision) return;
            result.textContent = f(
              'Action: {action}; reason: {reason}; marking gate blocked: {blocked}.',
              {
                action: t(
                  decision.action === 'set-private'
                    ? 'Set private'
                    : decision.action === 'set-external'
                      ? 'Set external'
                      : 'Leave absent',
                ),
                reason: getLanguage().toLowerCase().startsWith('ru')
                  ? t('marking-reason-' + decision.reason)
                  : decision.reason,
                blocked: t(decision.externalBlocked ? 'yes' : 'no'),
              },
            );
          } catch {
            if (this.markingViewEpoch === epoch && draftRevision === revision)
              result.textContent = t('Local preview unavailable.');
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Save')).onClick(async () => {
          const config = parsed();
          if (!config) {
            error.textContent = t('Invalid or unavailable marking rules.');
            return;
          }
          if (this.markingViewEpoch !== epoch) return;
          const revision = ++draftRevision;
          result.textContent = '';
          if (
            (await this.commit((settings) => {
              settings.markingRules = structuredClone(config);
            }, error)) &&
            this.markingViewEpoch === epoch &&
            draftRevision === revision
          ) {
            this.markingDraft = undefined;
            this.display();
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          if (this.markingViewEpoch !== epoch) return;
          this.markingDraft = undefined;
          this.display();
        }),
      );
  }

  private showGraphSettings(root: HTMLElement): void {
    const section = heading(root, 'Local knowledge graph');
    const pref = this.current().graph;
    new Setting(section)
      .setName(t('Graph mapping state'))
      .setDesc(
        t(
          pref?.state === 'configured'
            ? 'Graph mapping configured; readiness not verified.'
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
      epoch = this.markingViewEpoch;
    let revision = 0,
      saving = false;
    new Setting(section)
      .setName(t('Graph mapping (JSON)'))
      .setDesc(
        t('Explicit local typed relations; no source changes, AI calls or automatic expansion.'),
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
    new Setting(section)
      .setName(t('Graph mapping actions'))
      .addButton((button) =>
        button.setButtonText(t('Save mapping')).onClick(async () => {
          if (saving || this.markingViewEpoch !== epoch) return;
          const value = parseGraphDraft(this.graphDraft ?? '');
          if (!value) {
            error.textContent = t('Invalid graph mapping.');
            return;
          }
          const started = revision;
          saving = true;
          try {
            if (
              (await this.commit((s) => {
                s.graph = { state: 'configured', mapping: value };
              }, error)) &&
              this.markingViewEpoch === epoch &&
              started === revision
            ) {
              this.graphDraft = undefined;
              this.display();
            }
          } finally {
            saving = false;
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Disable graph')).onClick(async () => {
          if (saving || this.markingViewEpoch !== epoch) return;
          const started = revision;
          saving = true;
          try {
            if (
              (await this.commit((s) => {
                s.graph = { state: 'disabled' };
              }, error)) &&
              this.markingViewEpoch === epoch &&
              started === revision
            ) {
              this.graphDraft = undefined;
              this.display();
            }
          } finally {
            saving = false;
          }
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          if (saving || this.markingViewEpoch !== epoch) return;
          this.graphDraft = undefined;
          this.display();
        }),
      );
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
          'Basic/Expert changes the presentation only, not providers, permissions or index activity.',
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
    const ai = heading(root, 'AI capabilities (optional)');
    ai.createEl('p', {
      text: t(
        'Configure each task independently. Preferences are not readiness or permission to disclose content. Connection-check credentials are temporary and never saved.',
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
    this.showEffectivePolicy(root);
    if (!this.current().effectivePolicy) this.showMarkingRules(root);
    this.showDocuments(root);
    this.showIndex(root);
    if (expert) {
      this.showGraphSettings(root);
      this.showExpert(root);
    }
    if (focusKey) restoreSettingsFocus(root, focusKey);
  }
}
