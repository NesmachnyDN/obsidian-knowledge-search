import { Setting, getLanguage, type ButtonComponent } from 'obsidian';
import type { AiRole, ProviderFailureCode } from './contracts';
import { ConnectionCheckSession } from './connection-check';
import { pilotConfig } from './loopback-json';
import { providerDraft, type ProviderDraft } from '../search/settings-draft';
import { translateSettings, formatSettings } from '../search/settings-i18n';

const t = (source: string): string => translateSettings(source, getLanguage());
const f = (source: string, values: Record<string, string | number>): string =>
  formatSettings(source, values, getLanguage());

function failureText(error: ProviderFailureCode): string {
  const messages: Partial<Record<ProviderFailureCode, string>> = {
    CONFIG_INVALID: 'Check the connection settings and embedding dimension.',
    ENDPOINT_DENIED: 'For this check, enter an HTTP address in the form http://127.0.0.1:PORT.',
    UNAUTHENTICATED: 'Authentication failed. Check the bearer token.',
    FORBIDDEN: 'Access denied. Check provider permissions.',
    RATE_LIMITED: 'Provider rate limit reached.',
    QUOTA_EXCEEDED: 'A provider operation is already running or quota is exhausted.',
    TIMEOUT: 'Provider did not respond within the configured timeout.',
    NETWORK: 'Connection failed. Check the API address and whether the service is running.',
    SERVER_ERROR: 'Provider returned a server error.',
    MODEL_MISMATCH: 'Provider returned a different model or revision.',
    INVALID_RESPONSE: 'Provider response is incompatible with the selected role or dimension.',
    LIMIT_EXCEEDED: 'The test exceeds the configured input or response limits.',
    CANCELLED: 'Connection check cancelled.',
  };
  return t(messages[error] ?? 'Connection check unavailable.');
}

function checkResultText(
  result: NonNullable<Awaited<ReturnType<ConnectionCheckSession['run']>>>,
): string {
  return result.ok
    ? result.dimension === undefined
      ? f(
          'Connection works ({ms} ms). Save the connection to keep these settings. Content requests require permission separately.',
          {
            ms: result.elapsedMs,
          },
        )
      : f(
          'Connection works ({ms} ms); vector length: {dimension}. Save the connection, then prepare the semantic index in Search.',
          {
            ms: result.elapsedMs,
            dimension: result.dimension,
          },
        )
    : f('Check failed ({ms} ms): {reason} ({code})', {
        ms: result.elapsedMs,
        reason: failureText(result.error),
        code: result.error,
      });
}

/** Transient UI only. No token or test outcome reaches the preference model. */
export function renderConnectionCheck(
  form: HTMLElement,
  role: AiRole,
  draft: ProviderDraft,
  roleTitle: string,
): { reset: () => void; dispose: () => void } {
  const session = new ConnectionCheckSession();
  let version = 0,
    disposed = false,
    running = false;
  let token: HTMLInputElement | undefined, dimension: HTMLInputElement | undefined;
  let button: ButtonComponent;
  // Invalid/incomplete drafts remain editable and get a validation error on Check.
  // Canonical but unsupported origins are disabled before accepting a credential.
  const unsupportedOrigin = (): boolean => {
    const parsed = providerDraft(draft);
    if (!parsed.ok) return false;
    try {
      pilotConfig(parsed.value);
      return false;
    } catch {
      return true;
    }
  };
  const supported = (): boolean =>
    draft.transport === 'local' && role !== 'reranking' && !unsupportedOrigin();
  const dimensionRow =
    role !== 'embedding'
      ? undefined
      : new Setting(form)
          .setName(t('Expected embedding dimension'))
          .setDesc(
            t(
              'Enter the number of values in one embedding vector (1–4096) from the model documentation. Used only for this check.',
            ),
          )
          .addText((text) => {
            dimension = text.inputEl;
            dimension.type = 'number';
            dimension.min = '1';
            dimension.max = '4096';
            dimension.setAttribute(
              'aria-label',
              roleTitle + ' ' + t('Expected embedding dimension'),
            );
            text.onChange(() => reset());
          });
  const tokenRow =
    role === 'reranking'
      ? undefined
      : new Setting(form)
          .setName(t('One-check bearer token'))
          .setDesc(
            t(
              'Enter the API token required by the local service. It is cleared after the check and is not saved.',
            ),
          )
          .addText((text) => {
            token = text.inputEl;
            token.type = 'password';
            token.autocomplete = 'off';
            token.setAttribute('aria-label', roleTitle + ' ' + t('One-check bearer token'));
            text.onChange(() => reset(false));
          });
  const status = form.createEl('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.dataset.oksConnectionCheck = role;
  const row = new Setting(form).setName(t('Connection check'));
  row.addButton((component) => {
    button = component;
    button.setButtonText(t('Check'));
    button.buttonEl.setAttribute('aria-label', roleTitle + ' ' + t('Check'));
    button.onClick(async () => {
      if (disposed || running || form.hidden || !form.isConnected || !supported()) return;
      const parsed = providerDraft(draft);
      if (!parsed.ok) {
        status.textContent = t(parsed.message);
        return;
      }
      const raw = dimension?.value ?? '';
      const expected = role === 'embedding' && /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : undefined;
      if (role === 'embedding' && (expected === undefined || expected > 4096)) {
        status.textContent = t('Enter an expected embedding dimension from 1 to 4096.');
        return;
      }
      const secret = token?.value ?? '';
      if (token) token.value = '';
      if (!secret) {
        status.textContent = failureText('UNAUTHENTICATED');
        return;
      }
      const current = ++version;
      running = true;
      button.setDisabled(true);
      status.textContent = t('Checking connection…');
      const result = await session.run(role, parsed.value, secret, expected);
      if (disposed || version !== current || form.hidden || !form.isConnected) return;
      running = false;
      button.setDisabled(!supported());
      if (!result) {
        status.textContent = failureText('CANCELLED');
        return;
      }
      status.textContent = checkResultText(result);
    });
  });
  function reset(clearSecret = true): void {
    ++version;
    running = false;
    session.cancel();
    if (clearSecret && token) token.value = '';
    status.textContent = '';
    const enabled = supported() && !disposed;
    if (tokenRow) tokenRow.settingEl.hidden = !enabled;
    if (dimensionRow) dimensionRow.settingEl.hidden = !enabled;
    row.setDesc(
      t(
        draft.transport === 'cloud'
          ? 'Cloud connection checks are unavailable. Use a local HTTP service to test a connection.'
          : role === 'reranking'
            ? 'Connection check is unavailable for result ranking.'
            : unsupportedOrigin()
              ? 'For this check, enter an HTTP address in the form http://127.0.0.1:PORT.'
              : 'Send one test request using the entered settings. No notes are sent and nothing is saved or indexed. The service may charge for the request.',
      ),
    );
    button.setDisabled(!enabled);
  }
  reset();
  return {
    reset,
    dispose: () => {
      disposed = true;
      reset();
      session.dispose();
      if (dimension) dimension.value = '';
    },
  };
}
