import { commitCurrentDraft, runLocalPreview } from './settings-setup-actions';
import { Setting, getLanguage } from 'obsidian';
import { t, f, heading, settingsAlert as alert } from './settings-layout';
import type { SearchSettings } from './settings';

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

type PolicyEditorPorts = {
  current: () => SearchSettings;
  epoch: () => number;
  commit: (change: (settings: SearchSettings) => void, error: HTMLElement) => Promise<boolean>;
  display: () => void;
  previewMarking?: (config: NewMaterialRuleConfig) => Promise<NewMaterialDecision>;
  previewEffective?: (config: EffectivePolicyConfig) => Promise<EffectivePolicyDecision>;
  cancelEffectivePreview?: () => void;
};

/** Own only the related read-only/legacy policy drafts and rendered preview invalidation.
 * The tab remains the settings commit, view epoch and redraw owner.
 */
export class PolicySettingsEditor {
  private markingDraft?: { defaultAction: MarkAction; rules: string };
  private effectiveDraft?: string;
  private clearEffectivePreview?: () => void;

  constructor(private readonly ports: PolicyEditorPorts) {}

  invalidateEffectivePreview(): void {
    this.clearEffectivePreview?.();
  }

  clearPreview(): void {
    this.clearEffectivePreview = undefined;
  }

  showEffectivePolicy(root: HTMLElement): void {
    const section = heading(root, 'Read-only processing policy');
    const saved = this.ports.current().effectivePolicy;
    section.createEl('p', {
      text: t(
        saved
          ? 'Access rules saved. Use Preview active note to check how they apply.'
          : 'No custom access rules saved. Configure only if you need to change the default policy.',
      ),
    });
    section.createEl('p', {
      text: t(
        'Save to replace the old marking rules with this policy. Existing notes and their properties will not change. Requests to AI still require permission.',
      ),
    });
    this.effectiveDraft ??= JSON.stringify(saved ?? defaultEffectivePolicyConfig(), null, 2);
    const error = alert(section),
      result = section.createEl('p'),
      epoch = this.ports.epoch();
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
          'Edit the JSON rules for deciding which notes may be sent to AI. By default, notes without a verified mark are excluded. Private and restrictive rules take priority.',
        ),
      )
      .addTextArea((text) => {
        text.inputEl.setAttribute('aria-label', t('Effective policy (JSON)'));
        text.inputEl.rows = 8;
        text.inputEl.maxLength = MAX_EFFECTIVE_POLICY_CONFIG_BYTES;
        return text.setValue(this.effectiveDraft!).onChange((value) => {
          this.effectiveDraft = value;
          revision++;
          this.ports.cancelEffectivePreview?.();
          this.invalidateEffectivePreview();
        });
      });
    const close = () => {
      this.effectiveDraft = undefined;
      this.ports.display();
    };
    const persist = async (change: (settings: SearchSettings) => void, discardMarking: boolean) => {
      saving = true;
      const started = ++revision;
      this.ports.cancelEffectivePreview?.();
      this.invalidateEffectivePreview();
      try {
        await commitCurrentDraft(
          this.ports.commit,
          change,
          error,
          () => this.ports.epoch() === epoch && revision === started,
          () => {
            this.effectiveDraft = undefined;
            if (discardMarking) this.markingDraft = undefined;
            this.ports.display();
          },
        );
      } finally {
        saving = false;
      }
    };
    new Setting(section)
      .setName(t('Local rule actions'))
      .addButton((button) =>
        button.setButtonText(t('Preview active note')).onClick(async () => {
          if (saving || this.ports.epoch() !== epoch) return;
          await runLocalPreview({
            message: t,
            parse: parsed,
            preview: this.ports.previewEffective,
            invalid: 'Invalid or unavailable effective policy.',
            error,
            result,
            begin: () => ++previewRevision,
            current: (started) => this.ports.epoch() === epoch && previewRevision === started,
            format: (decision) =>
              f('Decision: {decision}; reason: {reason}. No provider authorization.', {
                decision: t(decision.decision === 'eligible' ? 'Eligible' : 'Denied'),
                reason: decision.reason,
              }),
          });
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Save read-only policy')).onClick(async () => {
          if (saving || this.ports.epoch() !== epoch) return;
          const config = parsed();
          if (!config) {
            error.textContent = t('Invalid or unavailable effective policy.');
            return;
          }
          await persist((settings) => {
            delete settings.markingRules;
            settings.effectivePolicy = structuredClone(config);
          }, true);
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Disable read-only policy')).onClick(async () => {
          if (saving || this.ports.epoch() !== epoch || !saved) return;
          await persist((settings) => {
            delete settings.effectivePolicy;
          }, false);
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          if (saving || this.ports.epoch() !== epoch) return;
          close();
        }),
      );
  }

  showMarkingRules(root: HTMLElement): void {
    const section = heading(root, 'New-material processing rules');
    section.createEl('p', {
      text: t(
        'Preview which processing mark the rules would assign to a new note. Preview does not modify the note or permit sending it to AI. Unknown origin or lifecycle excludes the note from external processing.',
      ),
    });
    const saved = this.ports.current().markingRules ?? defaultMarkingRules();
    const draft = (this.markingDraft ??= {
      defaultAction: saved.defaultAction,
      rules: JSON.stringify(saved.rules, null, 2),
    });
    const error = alert(section),
      result = section.createEl('p');
    result.setAttribute('aria-live', 'polite');
    const epoch = this.ports.epoch();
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
          'Define rules in JSON using folderSegments, importChannel, type, template, tags and properties. A private rule takes priority over an external rule.',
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
          await runLocalPreview({
            message: t,
            parse: parsed,
            preview: this.ports.previewMarking,
            invalid: 'Invalid or unavailable marking rules.',
            error,
            result,
            begin: () => ++draftRevision,
            current: (started) => this.ports.epoch() === epoch && draftRevision === started,
            format: (decision) =>
              f('Action: {action}; reason: {reason}; marking gate blocked: {blocked}.', {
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
              }),
          });
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Save')).onClick(async () => {
          const config = parsed();
          if (!config) {
            error.textContent = t('Invalid or unavailable marking rules.');
            return;
          }
          if (this.ports.epoch() !== epoch) return;
          const revision = ++draftRevision;
          result.textContent = '';
          await commitCurrentDraft(
            this.ports.commit,
            (settings) => {
              settings.markingRules = structuredClone(config);
            },
            error,
            () => this.ports.epoch() === epoch && draftRevision === revision,
            () => {
              this.markingDraft = undefined;
              this.ports.display();
            },
          );
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel')).onClick(() => {
          if (this.ports.epoch() !== epoch) return;
          this.markingDraft = undefined;
          this.ports.display();
        }),
      );
  }
}
