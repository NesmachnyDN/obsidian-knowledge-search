import { Setting, type App } from 'obsidian';
import { preferenceStatus } from './config';
import { renderConnectionCheck } from './connection-check-ui';
import { t, f, settingsDisclosure } from '../search/settings-layout';
import { SettingsConfirmationModal } from '../search/settings-confirmation-modal';
import {
  AI_ROLES,
  type AiRole,
  type ProviderConfig,
  type ProviderPreference,
  type ProviderPreferences,
  type AiOperationStatus,
} from './contracts';
import {
  embeddingSpaceChanged,
  newProviderDraft,
  providerDraft,
  type ProviderDraft,
} from '../search/settings-draft';

export type AiDrafts = Partial<Record<AiRole, ProviderDraft>>;
const titles: Record<AiRole, string> = {
  embedding: 'Semantic search · embeddings',
  reranking: 'Improve result ranking · reranking',
  generation: 'Evidence-based answers · LLM',
};

const purpose: Record<AiRole, string> = {
  embedding:
    'Search by meaning, including words that do not exactly match the query. Requires an embedding model and a semantic index.',
  reranking:
    'Reorder retrieved passages by relevance. The current ranking tool uses test data; a live ranking model is unavailable.',
  generation: 'Generate an answer from selected search results using a language model.',
};

export type OperationStatusReader = (role: AiRole) => AiOperationStatus;
function operationText(status?: AiOperationStatus, role?: AiRole): string {
  const fixture =
    role === 'reranking' ? ' ' + t('Uses test data rather than a live ranking model.') : '';
  if (!status || status.phase === 'idle')
    return t('No AI request running. Start an AI operation from Search.');
  if (status.phase === 'permission-required')
    return t('Review the sources and confirm the request in Search.') + fixture;
  if (status.phase === 'busy') return t('Preparing or running your AI request.') + fixture;
  if (status.phase === 'complete')
    return t('Last request completed. Confirm the next request in Search.') + fixture;
  return f('Failed or cancelled: {error}. Offline search remains separate.', {
    error: status.error ?? 'NOT_READY',
  });
}
export function refreshProviderOperationStatus(
  root: HTMLElement,
  status?: OperationStatusReader,
): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-oks-operation]')) {
    const role = el.dataset.oksOperation as AiRole;
    if (AI_ROLES.includes(role)) el.textContent = operationText(status?.(role), role);
  }
}

function renderProviderIdentity(
  form: HTMLElement,
  role: AiRole,
  draft: ProviderDraft,
  changed: () => void,
): void {
  for (const [key, title, help] of [
    [
      'origin',
      'API origin',
      'Enter protocol, host and port only, for example http://127.0.0.1:8765. Do not include /v1, a token or login details.',
    ],
    [
      'model',
      'Model ID',
      'Enter the model ID exposed by the service, without the @revision suffix.',
    ],
    [
      'revision',
      'Model revision',
      'Enter the exact model revision configured on the service. OKS requests the model as model ID@revision, for example my-model@v1.',
    ],
  ] as const) {
    new Setting(form)
      .setName(t(title))
      .setDesc(t(help))
      .addText((text) => {
        text.inputEl.setAttribute('aria-label', t(titles[role]) + ' ' + t(title));
        return text
          .setValue(draft[key])
          .setPlaceholder(key === 'origin' ? 'http://127.0.0.1:8765' : t('Required'))
          .onChange((value) => {
            draft[key] = value;
            changed();
          });
      });
  }
}

function renderProviderLimits(
  form: HTMLElement,
  role: AiRole,
  draft: ProviderDraft,
  changed: () => void,
): void {
  for (const [key, title, help] of [
    ['timeoutMs', 'Timeout (ms, 100–30000)', 'Maximum time to wait for one provider request.'],
    [
      'maxInputBytes',
      'Maximum input (bytes, 1–65536)',
      'Maximum combined text size sent in one request.',
    ],
    [
      'maxCandidates',
      'Maximum candidates (1–50)',
      'Maximum number of retrieved passages sent to the model.',
    ],
    ['maxOutputTokens', 'Maximum output tokens (1–4096)', 'Maximum answer length in model tokens.'],
  ] as const) {
    new Setting(form)
      .setName(t(title))
      .setDesc(t(help))
      .addText((text) => {
        text.inputEl.type = 'number';
        text.inputEl.setAttribute('aria-label', t(titles[role]) + ' ' + t(title));
        text.setValue(draft[key]).onChange((value) => {
          draft[key] = value;
          changed();
        });
      });
  }
}

/** A preference is never proof of readiness, a consent grant, or an API call. */
export function renderProviderSettings(
  root: HTMLElement,
  app: App,
  preferences: ProviderPreferences,
  drafts: AiDrafts,
  openEditors: Set<string>,
  expert: boolean,
  save: (role: AiRole, preference: ProviderPreference) => Promise<void>,
  refresh: (focusKey: string) => void,
  operationStatus?: OperationStatusReader,
  roles: readonly AiRole[] = AI_ROLES,
): () => void {
  const disposers: (() => void)[] = [];
  for (const role of roles) {
    const pref = preferences[role];
    const known = preferenceStatus(role, pref);
    const section = root.createEl('section');
    section.className = 'oks-settings-role';
    section.setAttribute('aria-label', t(titles[role]));
    const heading = section.createEl('h3', { text: t(titles[role]) });
    heading.tabIndex = -1;
    const headline =
      pref.state === 'disabled'
        ? 'Disabled · Not configured'
        : pref.state === 'invalid'
          ? 'Unavailable · Invalid saved preferences'
          : 'Settings saved · Check the connection where available before use';
    new Setting(section)
      .setName(t('Provider state'))
      .setDesc(
        t(purpose[role]) + ' ' + t(headline) + (known.error ? ' (' + known.error + ')' : ''),
      );
    const operation = new Setting(section)
      .setName(t('Current AI operation'))
      .setDesc(operationText(operationStatus?.(role), role));
    operation.descEl.dataset.oksOperation = role;
    const draft = drafts[role] ?? newProviderDraft(pref);
    const key = 'ai-' + role;
    let resetCheck = (): void => {};
    const disclosure = settingsDisclosure(
      section,
      openEditors,
      key,
      'Connection',
      'Configure',
      () => {
        drafts[role] = draft;
      },
      () => resetCheck(),
    );
    const form = disclosure.form;
    form.setAttribute('aria-label', t(titles[role]) + ' ' + t('editor'));
    const finish = (): void => {
      resetCheck();
      delete drafts[role];
      openEditors.delete(key);
      refresh(key);
    };
    const localHelp = form.createEl('p', {
      text: t(
        'For an actual local connection, start a compatible service on this computer and enter http://127.0.0.1:PORT. The port must match the service settings.',
      ),
    });
    const cloudHelp = form.createEl('p', {
      text: t(
        'Cloud requests are unavailable. You can save the address and model, but notes will not be sent to the cloud.',
      ),
    });
    const showTransport = (): void => {
      localHelp.hidden = draft.transport !== 'local';
      cloudHelp.hidden = draft.transport !== 'cloud';
    };
    new Setting(form).setName(t('Connection type')).addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute('aria-label', t(titles[role]) + ' ' + t('connection type'));
      return dropdown
        .addOption('local', t('Local API (loopback)'))
        .addOption('cloud', t('Cloud HTTPS (unavailable)'))
        .setValue(draft.transport)
        .onChange((value) => {
          draft.transport = value as ProviderDraft['transport'];
          drafts[role] = draft;
          showTransport();
          resetCheck();
        });
    });
    showTransport();
    renderProviderIdentity(form, role, draft, () => {
      drafts[role] = draft;
      resetCheck();
    });
    if (expert)
      renderProviderLimits(form, role, draft, () => {
        drafts[role] = draft;
        resetCheck();
      });
    if (role === 'embedding') {
      form.createEl('p', {
        text: t(
          'After changing the embedding service or model, prepare a new semantic index in Search. Saving the connection does not rebuild it automatically.',
        ),
      });
    } else {
      form.createEl('p', {
        text: t('Changing this connection does not require rebuilding the semantic index.'),
      });
    }
    const connection = renderConnectionCheck(form, role, draft, t(titles[role]));
    resetCheck = connection.reset;
    disposers.push(connection.dispose);
    const error = form.createEl('p');
    error.setAttribute('role', 'alert');
    error.setAttribute('aria-live', 'polite');
    const persist = async (next: ProviderConfig): Promise<void> => {
      try {
        await save(role, next);
        finish();
      } catch {
        error.textContent = t(
          'Could not save settings. Your changes remain in the form; retry or cancel.',
        );
      }
    };
    new Setting(form)
      .setName(t('Draft preferences'))
      .addButton((button) =>
        button.setButtonText(t('Save connection')).onClick(async () => {
          resetCheck();
          const result = providerDraft(draft);
          if (!result.ok) {
            error.textContent = t(result.message);
            return;
          }
          error.textContent = '';
          if (role === 'embedding' && embeddingSpaceChanged(pref, result.value)) {
            const next = result.value;
            new SettingsConfirmationModal(app, {
              title: 'Embedding space change',
              description:
                'The new embedding model cannot use vectors from the previous model. Save the connection and prepare a new semantic index in Search. The previous index is kept until the new one is ready.',
              label: 'Save preferences only',
              confirm: async (close) => {
                close();
                await persist(next);
              },
            }).open();
          } else await persist(result.value);
        }),
      )
      .addButton((button) =>
        button.setButtonText(t('Cancel draft')).onClick(() => {
          finish();
        }),
      )
      .addButton((button) =>
        button
          .setButtonText(t('Disable role'))
          .setWarning()
          .onClick(async () => {
            resetCheck();
            try {
              await save(role, { state: 'disabled' });
              finish();
            } catch {
              error.textContent = t('Disable failed. Saved settings were not changed.');
            }
          }),
      );
    if (pref.state === 'configured') {
      new Setting(section)
        .setName(t('Active assignment'))
        .setDesc(
          t(pref.transport === 'cloud' ? 'Cloud / not authorized' : 'Local API / not verified'),
        )
        .addButton((b) =>
          b.setButtonText(t('Details')).onClick(() => {
            disclosure.open();
          }),
        );
    }
  }
  return () => {
    for (const dispose of disposers) dispose();
  };
}
