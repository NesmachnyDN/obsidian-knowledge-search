import { reloadBarrierMap, publishDrain, trackReloadDrain } from './reload-barrier';
import { randomUUID } from 'node:crypto';
import {
  GenerationPolicyHost,
  ProcessingPolicyHost,
  RerankPolicyHost,
  type FreshLifecycleObserver,
  type GenerationPolicyHostState,
} from './ai/generation-policy-host';
import { GenerationCredentialAuthority } from './ai/generation-credential';
import {
  GenerationPolicyGate,
  policyOriginals,
  type ProcessingPolicyInput,
} from './ai/generation-policy';
import { configDigest } from './ai/disclosure';
import { NewMaterialTracker } from './ai/new-material-tracker';
import { NativeLifecycleOwner } from './ai/native-lifecycle-owner';
import { InitialBaselineModal, baselineNotice } from './ai/native-baseline-modal';
import {
  decideEffectivePolicy,
  validEffectivePolicyConfig,
  type EffectivePolicyConfig,
  type EffectivePolicyDecision,
} from './ai/effective-policy';
import {
  decideNewMaterialMarking,
  type NewMaterialRuleConfig,
  type NewMaterialDecision,
} from './ai/new-material-policy';
import { DenseMachine } from './ai/dense-machine';
import { DenseUiController } from './ai/dense-ui-controller';
import { ApiDenseHost } from './ai/dense-host';
import { AdvancedHealthBridge } from './advanced/health';
import { AdvancedIngestionManager } from './advanced/manager';
import { AdvancedRetrievalManager } from './advanced/retrieval-manager';
import { AdvancedSearchModal } from './advanced/search-modal';
import { ModelError } from './advanced/model-protocol';
import { readSource, trustedVaultRoot } from './advanced/source';
import type {
  AdvancedEvidenceHit,
  RetrievalRequest,
  RetrievalResponse,
} from './advanced/retrieval';
import { IngestError, type IngestResponse } from './advanced/protocol';
import {
  apiVersion,
  Platform,
  FileSystemAdapter,
  getLanguage,
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  TFile,
  type App,
  type TAbstractFile,
} from 'obsidian';
import { ProbeController } from './controller';
import { FIXTURE_PATH, type Response } from './protocol';
import { Supervisor } from './supervisor';
import { StandaloneEngine } from './standalone/engine';
import { createVerifiedAttachmentPort, type AttachmentPort } from './standalone/attachment-port';
import { BoundedVaultReader, privateIndexPath } from './standalone/source';
import { GenerationStore } from './standalone/storage';
import { WorkerMarkdownParser } from './standalone/worker';
import { hash, StandaloneError, validDocumentPath, type EvidenceHit } from './standalone/contracts';
import { join, resolve } from 'node:path';
import { SearchController, StandaloneApi } from './search/controller';
import { purgeDerivedIndex } from './search/purge';
import { defaultSettings, parseSettings, type SearchSettings } from './search/settings';
import { configuredGraph } from './search/graph-settings';
import { SearchSettingsTab } from './search/settings-tab';
import { SearchView, SEARCH_VIEW } from './search/view';
import { ChatView, CHAT_VIEW } from './search/chat-view';
import { editorChatScope } from './search/chat-native-scope';
import { settingsLocale } from './search/settings-i18n';
import { renderProviderSettings, type AiDrafts } from './ai/settings-ui';
import { applySettingsLayout } from './search/settings-layout';
import { obsidianNavigator, obsidianAttachmentLinks } from './search/obsidian-navigation';
import { verifySpan, type SourceNavigator } from './search/navigation';
import {
  captureNativeExclusions,
  type NativeExclusionLease,
  type NativeExclusionRetirement,
} from './search/native-exclusions';

// Distinct resource owners retain their existing reload-safe global maps.
const barriers = reloadBarrierMap('oks.standalone.close-barriers');
const pathBarriers = reloadBarrierMap('oks.standalone.path-barriers');
const advancedBarriers = reloadBarrierMap('oks.advanced.close-barriers.v1');
const ingestionBarriers = reloadBarrierMap('oks.ingestion.close-barriers.v1');
const lifecycleBarriers = reloadBarrierMap('oks.policy.lifecycle-owner.close-barriers.v1');
const settingsBarriers = reloadBarrierMap('oks.settings.close-barriers.v1');

class ResultModal extends Modal {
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
export default class SyntheticEvidencePlugin extends Plugin {
  settings: SearchSettings = defaultSettings();
  private navigator?: SourceNavigator<TFile>;
  private chatSettings?: Modal;
  private settingsTab?: SearchSettingsTab;
  private chatOpenEpoch = 0;
  private retiringNavigator?: SourceNavigator<TFile>;
  private sourceReader?: BoundedVaultReader;
  /** The one native exclusion authority for the current source owner. */
  private nativeExclusions?: NativeExclusionLease & { readonly rootPath: string };
  private readonly markingTracker = new NewMaterialTracker<TFile>();
  private lifecycleOwner?: { owner: NativeLifecycleOwner<TFile>; key: string; revision: string };
  private baselineModal?: InitialBaselineModal;
  private baselineOpening = false;
  private denseHost?: ApiDenseHost;
  private denseSettingsChanging = false;
  // Retain the last completely applied runtime configuration until a
  // successful save and application reconcile any interrupted transaction.
  private settingsRuntimeBase?: SearchSettings;
  private settingsApplyInterrupted = false;
  private readonly denseUi = new DenseUiController({
    host: () => (this.unloaded || this.denseSettingsChanging ? undefined : this.denseHost),
    sharedFence: () =>
      this.unloaded ||
      this.denseSettingsChanging ||
      (this.searchController?.sharedAuthorityTransition() ?? false),
    revokeNavigation: () => this.navigator?.invalidate(),
    captureNavigationRetirement: () => {
      const navigator = this.navigator;
      return () => navigator?.invalidate();
    },
    navigate: async (hit) => {
      if (this.unloaded || this.denseSettingsChanging || !this.navigator)
        throw new StandaloneError('NAVIGATION_REJECTED');
      await this.navigator.open(hit);
    },
  });
  private readonly denseMachine = new DenseMachine(this.denseUi, {
    host: () =>
      this.unloaded ||
      this.denseSettingsChanging ||
      !this.settings.enabled ||
      this.settings.paused ||
      this.settings.ingestion.enabled ||
      this.settings.attachments?.enabled ||
      this.embeddingPolicyHost.selected()
        ? undefined
        : this.denseHost,
    preference: () => this.settings.ai.embedding,
  });
  // All prospective AI roles share one transient credential authority.  The
  // configured cloud target remains unadmitted; never fall back to pilot.
  private readonly aiCredential = new GenerationCredentialAuthority();
  private readonly aiPolicyGate = new GenerationPolicyGate();
  readonly denseApi = Object.freeze({
    apiVersion: 1 as const,
    request: (input: unknown) => this.denseMachine.request(input),
  });
  private rootId?: string;
  private initializing?: Promise<void>;
  private layoutReady = false;
  private lifecycleRevision = 0;
  /** Structural owner identity is safe to query even during its own physical read. */
  private currentLifecycleEvidenceRevision(scopeId: string): string | null {
    const binding = this.lifecycleOwner,
      reader = this.sourceReader;
    if (!binding || !reader || reader.rootId !== scopeId || this.unloaded) return null;
    const readiness = binding.owner.readiness();
    return (readiness === 'restored' || readiness === 'admitted') &&
      this.lifecycleOwner === binding &&
      this.sourceReader === reader
      ? binding.revision
      : null;
  }
  private readonly lifecycleObserver: FreshLifecycleObserver = {
    revision: (scopeId) => this.currentLifecycleEvidenceRevision(scopeId),
    observe: async (scopeId, revision, requests, signal) => {
      const binding = this.lifecycleOwner,
        reader = this.sourceReader;
      if (
        signal.aborted ||
        !binding ||
        !reader ||
        this.currentLifecycleEvidenceRevision(scopeId) !== revision
      )
        return null;
      const result = await binding.owner.observeCommittedLifecycle(requests);
      return !signal.aborted &&
        this.lifecycleOwner === binding &&
        this.sourceReader === reader &&
        this.currentLifecycleEvidenceRevision(scopeId) === revision &&
        result.ok
        ? result.observations
        : null;
    },
  };
  private settingsQueue: Promise<void> = Promise.resolve();
  private purgeInFlight?: Promise<number>;
  readonly advancedHealth = new AdvancedHealthBridge();
  readonly advancedIngestion = new AdvancedIngestionManager((work) =>
    this.trackAdvancedRetirement(work),
  );
  readonly advancedRetrieval = new AdvancedRetrievalManager(this.advancedIngestion, (work) =>
    this.trackAdvancedRetirement(work),
  );
  private trackAdvancedRetirement(work: Promise<void>): void {
    this.searchController.trackSourceDrain(this.trackStorageDrain(work));
  }
  private advancedStartup?: Promise<void>;
  // Cloud selection is never a local pilot. Actual profile admission is a
  // later provider-specific gate; a configured URL cannot issue a profile.
  private readonly generationPolicyHost = new GenerationPolicyHost(
    () =>
      this.settings.ai.generation.state === 'configured' &&
      this.settings.ai.generation.transport === 'cloud',
    () => this.standalone,
    (input) => this.policyHostState(input),
    this.lifecycleObserver,
  );
  private readonly rerankPolicyHost = new RerankPolicyHost(
    () =>
      this.settings.ai.reranking.state === 'configured' &&
      this.settings.ai.reranking.transport === 'cloud',
    () => this.standalone,
    (input) => this.policyHostState(input),
    this.lifecycleObserver,
  );
  private readonly embeddingPolicyHost = new ProcessingPolicyHost<'embedding'>(
    () =>
      this.settings.ai.embedding.state === 'configured' &&
      this.settings.ai.embedding.transport === 'cloud',
    () => this.standalone,
    (input) => this.policyHostState(input),
    'embedding',
    (input) => this.denseHost?.resolvedPolicyScope(input) ?? null,
    this.lifecycleObserver,
  );
  private policyHostState(
    input: Pick<
      ProcessingPolicyInput<'generation' | 'reranking' | 'embedding'>,
      'role' | 'scopeId' | 'scopeSources' | 'sources'
    >,
  ): GenerationPolicyHostState | null {
    const config = this.settings.ai[input.role],
      reader = this.sourceReader;
    if (
      this.unloaded ||
      this.denseSettingsChanging ||
      !reader ||
      reader.rootId !== input.scopeId ||
      config.state !== 'configured' ||
      this.currentNativeScopeId() !== input.scopeId ||
      !policyOriginals(input).every((source) => this.nativePathAllowed(source.sourceId))
    )
      return null;
    if (this.settings.effectivePolicy) {
      const adapter = this.app.vault.adapter;
      if (!(adapter instanceof FileSystemAdapter) || !reader.matchesRootPath(adapter.getBasePath()))
        return null;
      return {
        config,
        profile: null,
        adapter: 'unadmitted-cloud',
        policyRevision: String(this.searchController.sourceAuthorityRevision()),
        configRevision: configDigest(input.role, config),
        restrictions: [],
        materials: [],
        complete: true,
        mode: 'effective',
        effective: {
          config: this.settings.effectivePolicy,
          origins: policyOriginals(input).map(() => null),
        },
      };
    }
    // The prospective shared policy has no fresh descriptor proof at this
    // synchronous boundary. Never substitute ephemeral dry-run provenance.
    const materials = policyOriginals(input).map((source) => ({
      lifecycle: {
        state: 'unresolved' as const,
        sourceId: source.sourceId,
        sha256: source.sourceSha256,
        rootId: reader.rootId,
      },
      provenance: null,
    }));
    return {
      config,
      profile: null,
      adapter: 'unadmitted-cloud',
      policyRevision: String(this.searchController.sourceAuthorityRevision()),
      configRevision: configDigest(input.role, config),
      restrictions: [],
      rules: this.settings.markingRules,
      materials,
      complete: true,
    };
  }
  readonly searchController: SearchController = new SearchController(
    async (hit, authority) => {
      if (this.unloaded || this.denseSettingsChanging || !this.navigator)
        throw new StandaloneError('NAVIGATION_REJECTED');
      if (authority) await this.navigator.open(hit, authority);
      else await this.navigator.openBasic(hit);
    },
    () => this.advancedHealth.snapshot(),
    () => this.advancedIngestion.snapshot(),
    {
      config: () => this.settings.ai.reranking,
      scopeId: () => this.currentNativeScopeId(),
      verify: (hit) => this.verifyAiEvidence(hit),
    },
    {
      config: () => this.settings.ai.generation,
      scopeId: () => this.currentNativeScopeId(),
      verify: (hit) => this.verifyAiEvidence(hit),
    },
    () => this.revokeDenseAuthority(),
    undefined,
    this.generationPolicyHost,
    this.rerankPolicyHost,
    this.aiCredential,
    this.aiPolicyGate,
  );
  private revokeDenseAuthority(): void {
    this.denseUi.authority.revoke(() => {
      // Lexical navigation has its own revision even when both dense owners
      // are idle. Revoke it before any dense retirement can publish.
      // Retain an interrupted navigation owner; a newer instance cannot
      // substitute for it. D8 and UI retirement are independent obligations.
      const current = this.navigator;
      try {
        const retiring = this.retiringNavigator ?? current;
        this.retiringNavigator = retiring;
        retiring?.invalidate();
        this.retiringNavigator = undefined;
        if (current && current !== retiring) {
          this.retiringNavigator = current;
          current.invalidate();
          this.retiringNavigator = undefined;
        }
      } finally {
        try {
          this.denseMachine.invalidate(false);
        } finally {
          this.denseUi.invalidate();
        }
      }
    });
  }
  private async verifyAiEvidence(hit: EvidenceHit): Promise<void> {
    if (
      this.unloaded ||
      this.settings.attachments?.enabled ||
      !this.nativePathAllowed(hit.sourceId)
    )
      throw new StandaloneError('SOURCE_REJECTED');
    const reader = this.sourceReader,
      file = this.app.vault.getAbstractFileByPath(hit.sourceId);
    if (!reader || !(file instanceof TFile) || file.path !== hit.sourceId)
      throw new StandaloneError('SOURCE_REJECTED');
    verifySpan(hit, await reader.read(hit.sourceId));
    if (
      this.unloaded ||
      this.sourceReader !== reader ||
      this.app.vault.getAbstractFileByPath(hit.sourceId) !== file ||
      !this.nativePathAllowed(hit.sourceId)
    )
      throw new StandaloneError('SOURCE_CHANGED');
  }
  readonly api = new StandaloneApi(this.searchController);
  private loaded = false;
  private unloaded = false;
  private controller?: ProbeController;
  private resultModal?: ResultModal;
  // Existing native core; public consumers use the validated api object.
  standalone?: StandaloneEngine;
  standaloneError: string | null = null;
  async onload(): Promise<void> {
    if (this.loaded || this.unloaded) return;
    this.loaded = true;
    let saved: unknown;
    try {
      const key = this.settingsStorageKey();
      if (key !== undefined) await settingsBarriers.get(key);
      if (this.unloaded) return;
      saved = await this.loadData();
    } catch {
      saved = { version: -1 };
    } // Invalid/unreadable settings stay disabled and repairable in settings UI.
    if (this.unloaded) return;
    try {
      this.settings = parseSettings(saved);
    } catch {
      this.settings = { ...defaultSettings(), enabled: false };
      this.standaloneError = 'SETTINGS_INVALID';
    }
    this.searchController.configure(
      this.settings.enabled,
      this.settings.paused,
      this.standaloneError,
    );
    if (this.unloaded) return;
    this.registerView(
      SEARCH_VIEW,
      (leaf) =>
        new SearchView(
          leaf,
          this.searchController,
          () => this.settings,
          (action) => this.controlSearch(action),
          this.denseUi,
          this.denseMachine,
        ),
    );
    this.addCommand({
      id: 'open-standalone-search',
      name: 'Open Standalone search',
      callback: () => {
        void this.openSearch();
      },
    });
    this.registerView(
      CHAT_VIEW,
      (leaf) =>
        new ChatView(
          leaf,
          this.searchController,
          () => this.settings,
          () => this.openChatSettings(),
        ),
    );
    const chatLabel = (en: string, ru: string) =>
      settingsLocale(getLanguage()) === 'ru' ? ru : en;
    const chat = (kind?: 'active-note' | 'editor-selection') => {
      void this.openChat(kind).catch(
        (error) =>
          new Notice('OKS Chat: ' + (error instanceof StandaloneError ? error.code : 'NOT_READY')),
      );
    };
    this.addRibbonIcon('messages-square', chatLabel('Open OKS chat', 'Открыть чат OKS'), () =>
      chat(),
    );
    this.addCommand({
      id: 'open-chat',
      name: chatLabel('Open OKS chat', 'Открыть чат OKS'),
      callback: () => chat(),
    });
    this.addCommand({
      id: 'open-chat-active-note',
      name: chatLabel('Chat with active note', 'Чат по активной заметке'),
      callback: () => chat('active-note'),
    });
    this.addCommand({
      id: 'open-chat-editor-selection',
      name: chatLabel('Chat with editor selection', 'Чат по выделенному фрагменту'),
      callback: () => chat('editor-selection'),
    });
    this.addCommand({
      id: 'open-first-search-source',
      name: 'Verify and open first search source',
      callback: () => {
        void this.searchController.open(0);
      },
    });
    this.addCommand({
      id: 'confirm-initial-lifecycle-baseline',
      name: chatLabel(
        'Preview initial existing-material baseline',
        'Просмотреть исходный набор существующих материалов',
      ),
      callback: () => {
        void this.openInitialBaselinePreview();
      },
    });
    for (const action of ['pause', 'resume', 'cancel', 'rebuild'] as const)
      this.addCommand({
        id: `${action}-standalone`,
        name: `${action[0]!.toUpperCase() + action.slice(1)} Standalone indexing`,
        callback: () => {
          void this.controlSearch(action);
        },
      });
    this.controller = new ProbeController(new Supervisor(), {
      status: (value) => {
        if (this.unloaded) return;
        this.resultModal?.close();
        new Notice(`Synthetic probe: ${value}`);
      },
      result: (response) => {
        if (this.unloaded) return;
        this.resultModal?.close();
        this.resultModal = new ResultModal(this.app, response);
        this.resultModal.open();
      },
    });
    this.settingsTab = new SearchSettingsTab(
      this.app,
      this,
      () => this.settings,
      (change) => this.patchSettings(change),
      () => this.purgeIndex(),
      () => this.advancedHealth.snapshot(),
      () => this.checkAdvancedHealth(),
      () => this.advancedIngestion.snapshot(),
      () => this.ingestAdvancedActiveFile(),
      () => this.advancedRetrieval.snapshot(),
      () => this.indexAdvancedActiveFile(),
      () => this.openAdvancedSearch(),
      () => this.cancelAdvancedWork(),
      () => this.indexAdvancedActiveFile(true),
      () => this.searchController.status(),
      () => this.searchController.snapshot().response ?? undefined,
      (role) =>
        role === 'embedding'
          ? this.denseMachine.pending()
            ? { phase: 'permission-required', error: null }
            : this.denseUi.operationStatus()
          : this.searchController.evidenceOperationStatus(role),
      (config) => this.previewNewMaterial(config),
      (config) => this.previewEffectivePolicy(config),
      () => this.searchController.cancelLocalPolicyPreview(),
    );
    this.addSettingTab(this.settingsTab);
    const retirePreview = () => {
      this.searchController.cancelLocalPolicyPreview();
      this.settingsTab?.invalidateEffectivePreview();
    };
    this.registerEvent(this.app.workspace.on('file-open', retirePreview));
    this.registerEvent(this.app.workspace.on('active-leaf-change', retirePreview));
    this.addCommand({
      id: 'ingest-active-advanced-source',
      name: 'Ingest active Vault document (Advanced opt-in)',
      callback: () => {
        void this.ingestAdvancedActiveFile().catch(
          (error) =>
            new Notice(
              'OKS Advanced: ' +
                (error instanceof IngestError ? error.code : 'ADVANCED_UNAVAILABLE'),
            ),
        );
      },
    });
    this.addCommand({
      id: 'index-active-advanced-source',
      name: 'Build BGE-M3 index for active Vault document (Advanced)',
      callback: () => {
        void this.indexAdvancedActiveFile().catch(
          (error) =>
            new Notice(
              'OKS Advanced: ' + (error instanceof Error ? error.message : 'INDEX_FAILED'),
            ),
        );
      },
    });
    this.addCommand({
      id: 'rebuild-active-advanced-source',
      name: 'Rebuild model index for active Vault document (Advanced)',
      callback: () => {
        void this.indexAdvancedActiveFile(true).catch(
          (error) =>
            new Notice(
              'OKS Advanced: ' + (error instanceof Error ? error.message : 'INDEX_FAILED'),
            ),
        );
      },
    });
    this.addCommand({
      id: 'open-advanced-search',
      name: 'Open Advanced lexical/dense/hybrid search',
      callback: () => {
        this.openAdvancedSearch();
      },
    });
    this.addCommand({
      id: 'cancel-advanced-work',
      name: 'Cancel Advanced indexing / retrieval',
      callback: () => {
        void this.cancelAdvancedWork().catch(() => new Notice('OKS Advanced: cancel failed'));
      },
    });
    this.addCommand({
      id: 'run-synthetic-evidence-probe',
      name: 'Run synthetic evidence probe',
      callback: () => {
        void this.runProbe();
      },
    });
    this.addCommand({
      id: 'cancel-synthetic-evidence-probe',
      name: 'Cancel synthetic evidence probe',
      callback: () => this.controller?.cancel(),
    });
    // Changes can arrive before the asynchronous core has opened; startup does
    // a full authoritative reconciliation after the event handlers are registered.
    const nativeChange = (
      file: TAbstractFile,
      oldPath?: string,
      fixtureChange = false,
      event: 'create' | 'modify' | 'delete' | 'rename' | 'metadata' = 'metadata',
    ): void => {
      if (this.unloaded) return;
      // Do this before consulting paths or notifying any other observer.  A
      // native event is not yet an accepted exact-version transition.
      this.retireLifecycleOwner();
      const paths = oldPath === undefined ? [file.path] : [file.path, oldPath];
      if (
        !this.settings.effectivePolicy &&
        this.layoutReady &&
        file instanceof TFile &&
        this.app.vault.getAbstractFileByPath(file.path) === file
      ) {
        if (event === 'create') this.markingTracker.created(file.path, file);
        else if (event === 'rename' && oldPath !== undefined)
          this.markingTracker.renamed(oldPath, file.path, file);
        else if (event === 'modify' || event === 'metadata')
          this.markingTracker.changed(file.path, file);
        else for (const path of paths) this.markingTracker.invalidate(path);
      } else if (!this.settings.effectivePolicy)
        for (const path of paths) this.markingTracker.invalidate(path);
      // Pin concrete owners and immutable path values before any callback.
      const navigator = this.navigator,
        engine = this.standalone,
        dense = this.denseHost;
      const ingestion = this.advancedIngestion,
        retrieval = this.advancedRetrieval;
      const obligations: (() => void)[] = [
        () => navigator?.invalidate(),
        ...paths.map((path) => () => engine?.changed(path)),
        () => dense?.invalidateSources(paths),
        ...paths.flatMap((path) => [
          () => ingestion.invalidate(path),
          () => retrieval.invalidate(path),
        ]),
      ];
      if (fixtureChange) {
        const affectsFixture = paths.some(
          (path) => path === FIXTURE_PATH || FIXTURE_PATH.startsWith(path + '/'),
        );
        const probe = this.controller,
          modal = this.resultModal;
        if (affectsFixture)
          obligations.push(
            () => probe?.cancel(),
            () => modal?.close(),
          );
      }
      this.searchController.invalidateSource(obligations);
      this.settingsTab?.invalidateEffectivePreview();
    };
    this.registerEvent(
      this.app.vault.on('create', (file) => nativeChange(file, undefined, false, 'create')),
    );
    this.registerEvent(
      this.app.vault.on('modify', (file) => nativeChange(file, undefined, true, 'modify')),
    );
    this.registerEvent(
      this.app.vault.on('delete', (file) => nativeChange(file, undefined, true, 'delete')),
    );
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => nativeChange(file, oldPath, true, 'rename')),
    );
    this.registerEvent(this.app.metadataCache.on('changed', (file) => nativeChange(file)));
    // The renderer remains responsive during Obsidian's initial layout/mount.
    // A full reconciliation covers all source changes before layout readiness.
    this.app.workspace.onLayoutReady(() => {
      this.layoutReady = true;
      if (!this.unloaded) {
        void this.initializeStandalone();
        void this.initializeAdvanced();
      }
    });
  }
  /** Explicit, read-only active-note preview, never an admission or a writer. */
  private async previewNewMaterial(config: NewMaterialRuleConfig): Promise<NewMaterialDecision> {
    // Revocable engine preview requires an independent host operation
    // authority; the legacy callback-only host cannot provide it (#78/#79).
    if (!this.legacySourceRouteAdmitted()) throw new StandaloneError('SOURCE_REJECTED');
    const engine = this.standalone,
      reader = this.sourceReader,
      file = this.app.workspace.getActiveFile();
    if (
      !engine ||
      !reader ||
      !(file instanceof TFile) ||
      this.unloaded ||
      this.denseSettingsChanging
    )
      throw new StandaloneError('SOURCE_REJECTED');
    const path = file.path,
      revision = this.searchController.sourceAuthorityRevision();
    if (this.settings.effectivePolicy) throw new StandaloneError('SOURCE_REJECTED');
    const lifecycle = this.markingTracker.state(path, file);
    const current = () =>
      !this.unloaded &&
      !this.denseSettingsChanging &&
      this.standalone === engine &&
      this.sourceReader === reader &&
      this.searchController.sourceAuthorityCurrent(revision) &&
      this.app.workspace.getActiveFile() === file &&
      file.path === path &&
      this.app.vault.getAbstractFileByPath(path) === file &&
      this.markingTracker.state(path, file) === lifecycle;
    if (!current()) throw new StandaloneError('SOURCE_CHANGED');
    const proof = await engine.previewPolicyMetadata(path, current);
    if (!current()) throw new StandaloneError('SOURCE_CHANGED');
    return decideNewMaterialMarking(config, {
      sourceId: path,
      sha256: proof.sha256,
      rootId: reader.rootId,
      proof,
      lifecycle: { state: lifecycle, sourceId: path, sha256: proof.sha256, rootId: reader.rootId },
      provenance: null,
    });
  }
  /** Prospective local decision over one current original; no admission or lifecycle registration. */
  private async previewEffectivePolicy(
    config: EffectivePolicyConfig,
  ): Promise<EffectivePolicyDecision> {
    const engine = this.standalone,
      reader = this.sourceReader,
      file = this.app.workspace.getActiveFile(),
      adapter = this.app.vault.adapter;
    if (
      !engine ||
      !reader ||
      !(file instanceof TFile) ||
      !(adapter instanceof FileSystemAdapter) ||
      this.unloaded ||
      this.denseSettingsChanging
    )
      throw new StandaloneError('SOURCE_REJECTED');
    const path = file.path,
      root = adapter.getBasePath();
    if (
      !validEffectivePolicyConfig(config) ||
      !this.nativePathAllowed(path) ||
      this.currentNativeScopeId() !== reader.rootId
    )
      throw new StandaloneError('SOURCE_REJECTED');
    const snapshot = structuredClone(config),
      operation = this.searchController.beginLocalPolicyPreview();
    const current = () =>
      operation.current() &&
      !this.unloaded &&
      !this.denseSettingsChanging &&
      this.standalone === engine &&
      this.sourceReader === reader &&
      this.app.vault.adapter === adapter &&
      adapter.getBasePath() === root &&
      reader.matchesRootPath(root) &&
      this.app.workspace.getActiveFile() === file &&
      file.path === path &&
      this.app.vault.getAbstractFileByPath(path) === file &&
      this.nativePathAllowed(path) &&
      operation.current();
    try {
      if (!current()) throw new StandaloneError('SOURCE_CHANGED');
      const proof = await engine.previewPolicyMetadata(path, current, true, operation.signal);
      if (!current()) throw new StandaloneError('SOURCE_CHANGED');
      return decideEffectivePolicy(snapshot, {
        sourceId: path,
        sha256: proof.sha256,
        rootId: reader.rootId,
        proof,
        origin: null,
      });
    } finally {
      operation.release();
    }
  }
  async openSearch(): Promise<void> {
    if (this.unloaded) return;
    const leaf =
      this.app.workspace.getLeavesOfType(SEARCH_VIEW)[0] ?? this.app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: SEARCH_VIEW, active: true });
    if (!this.unloaded) await this.app.workspace.revealLeaf(leaf);
  }
  /** Explicit editor capture is pinned before opening the chat leaf. */
  async openChat(kind?: 'active-note' | 'editor-selection'): Promise<void> {
    const epoch = ++this.chatOpenEpoch;
    const revision = this.searchController.sourceAuthorityRevision();
    const current = () =>
      !this.unloaded &&
      !this.denseSettingsChanging &&
      epoch === this.chatOpenEpoch &&
      this.searchController.sourceAuthorityCurrent(revision);
    if (!current()) throw new StandaloneError('SOURCE_CHANGED');
    let captured: ReturnType<typeof editorChatScope> | undefined;
    let pinned = () => current();
    if (kind) {
      const reader = this.sourceReader,
        view = this.app.workspace.getActiveViewOfType(MarkdownView),
        file = view?.file;
      if (!reader || !view || !(file instanceof TFile))
        throw new StandaloneError('SOURCE_REJECTED');
      const path = file.path,
        editor = view.editor;
      if (!current() || !this.nativePathAllowed(path)) throw new StandaloneError('SOURCE_REJECTED');
      const editorText = editor.getValue();
      const selections = () =>
        editor.listSelections().map((item) => ({
          anchor: { line: item.anchor.line, utf16Column: item.anchor.ch },
          head: { line: item.head.line, utf16Column: item.head.ch },
        }));
      const selected = selections(),
        selectionKey = JSON.stringify(selected);
      if (kind === 'editor-selection' && selected.length !== 1)
        throw new StandaloneError('SCOPE_INVALID');
      pinned = () =>
        current() &&
        this.sourceReader === reader &&
        view.file === file &&
        file.path === path &&
        this.app.vault.getAbstractFileByPath(path) === file &&
        view.editor === editor &&
        this.nativePathAllowed(path) &&
        editor.getValue() === editorText &&
        (kind !== 'editor-selection' || JSON.stringify(selections()) === selectionKey);
      const active = () =>
        pinned() && this.app.workspace.getActiveViewOfType(MarkdownView) === view;
      if (!active()) throw new StandaloneError('SOURCE_CHANGED');
      const bytes = await reader.read(path);
      if (!active()) throw new StandaloneError('SOURCE_CHANGED');
      captured = editorChatScope(kind, path, editorText, bytes, selected[0]);
    }
    const leaf =
      this.app.workspace.getLeavesOfType(CHAT_VIEW)[0] ?? this.app.workspace.getLeaf('tab');
    if (!pinned()) throw new StandaloneError('SOURCE_CHANGED');
    if (!(leaf.view instanceof ChatView))
      await leaf.setViewState({ type: CHAT_VIEW, active: true });
    if (!pinned() || !(leaf.view instanceof ChatView)) throw new StandaloneError('SOURCE_CHANGED');
    const chat = leaf.view;
    if (captured) chat.applyHostScope(captured);
    if (current()) await this.app.workspace.revealLeaf(leaf);
  }
  private openChatSettings(): void {
    if (this.unloaded) return;
    this.chatSettings?.close();
    const plugin = this,
      drafts: AiDrafts = {},
      openEditors = new Set<string>(['ai-generation']);
    const modal = new (class extends Modal {
      private active = false;
      private release?: () => void;
      onOpen(): void {
        this.active = true;
        this.render();
      }
      private render(): void {
        if (!this.active || plugin.unloaded) return;
        this.release?.();
        this.contentEl.replaceChildren();
        applySettingsLayout(this.contentEl);
        this.release = renderProviderSettings(
          this.contentEl,
          plugin.app,
          plugin.settings.ai,
          drafts,
          openEditors,
          plugin.settings.presentationMode === 'expert',
          async (role, pref) => {
            if (!this.active || plugin.unloaded || role !== 'generation')
              throw new StandaloneError('CANCELLED');
            await plugin.patchSettings((settings) => {
              settings.ai[role] = pref;
            });
          },
          () => this.render(),
          undefined,
          ['generation'],
        );
      }
      onClose(): void {
        this.active = false;
        this.release?.();
        this.release = undefined;
        this.contentEl.replaceChildren();
      }
    })(this.app);
    this.chatSettings = modal;
    modal.open();
  }
  /** Explicit complete replacement (tests/machine adapter); never used by individual settings controls. */
  updateSettings(next: SearchSettings): Promise<void> {
    const snapshot = parseSettings(next);
    return this.queueSettings(() => snapshot);
  }
  /** Apply a field-level change at the dequeue boundary to prevent lost updates. */
  patchSettings(change: (s: SearchSettings) => void): Promise<void> {
    return this.queueSettings((current) => {
      const next = structuredClone(current);
      change(next);
      return next;
    });
  }
  private settingsStorageKey(): string | undefined {
    const adapter = this.app.vault.adapter;
    return adapter instanceof FileSystemAdapter
      ? JSON.stringify([resolve(adapter.getBasePath()), this.manifest.id])
      : undefined;
  }
  private persistSettings(settings: SearchSettings): Promise<void> {
    const key = this.settingsStorageKey();
    const prior = key === undefined ? undefined : settingsBarriers.get(key);
    // Only persistence, not the later storage-owner drain, blocks reload.
    const writing = Promise.resolve(prior).then(() => {
      // A queued write is not an admitted write. Unload may happen while
      // waiting for the previous barrier (or before this microtask runs).
      if (!this.unloaded) return this.saveData(settings);
    });
    if (key !== undefined) {
      const barrier = writing.then(
        () => undefined,
        () => undefined,
      );
      settingsBarriers.set(key, barrier);
      void barrier.then(() => {
        if (settingsBarriers.get(key) === barrier) settingsBarriers.delete(key);
      });
    }
    return writing;
  }
  private queueSettings(change: (current: SearchSettings) => SearchSettings): Promise<void> {
    if (this.unloaded) return Promise.resolve();
    const task = this.settingsQueue.then(async () => {
      if (this.purgeInFlight) await this.purgeInFlight.catch(() => {});
      if (this.unloaded) return;
      const settings = parseSettings(change(this.settings));
      if (this.unloaded) return;
      const recovering = this.settingsRuntimeBase !== undefined;
      const repairing = this.settingsApplyInterrupted;
      if (!recovering && JSON.stringify(settings) === JSON.stringify(this.settings)) return;
      // A view preference never revokes live requests, grants or index state.
      const { presentationMode: _oldMode, ...beforeRuntime } = this.settings;
      const { presentationMode: _newMode, ...afterRuntime } = settings;
      if (!recovering && JSON.stringify(beforeRuntime) === JSON.stringify(afterRuntime)) {
        await this.persistSettings(settings);
        if (!this.unloaded) this.settings = settings;
        return;
      }
      this.denseSettingsChanging = true;
      this.settingsTab?.invalidateEffectivePreview();
      this.retireLifecycleOwner();
      if (this.settings.effectivePolicy || settings.effectivePolicy) this.markingTracker.clear();
      try {
        // Revoke graph leases before any persistence or synchronous observers.
        this.standalone?.configureGraph(null);
        const retiringHost = this.denseHost;
        this.searchController.beginRuntimeSettingsChange(
          retiringHost,
          !settings.enabled ||
            JSON.stringify(this.settings.ai.reranking) !== JSON.stringify(settings.ai.reranking),
        );
        // Retirement publishes synchronous lifecycle observers. An observer
        // can unload this instance and start a replacement before persistence
        // has been reserved. Never start a new write after terminal unload.
        if (this.unloaded) return;
        this.settingsRuntimeBase ??= this.settings;
        try {
          await this.persistSettings(settings);
        } catch (error) {
          // A rejection is not proof of rollback. Read the durable snapshot
          // while the admission fence is still closed; future edits start
          // from that snapshot, not from superseded role preferences.
          if (!this.unloaded) {
            try {
              const durable = parseSettings(await this.loadData());
              if (!this.unloaded) {
                if (
                  !durable.enabled ||
                  JSON.stringify(this.settings.ai.reranking) !==
                    JSON.stringify(durable.ai.reranking)
                )
                  this.searchController.revokeRerankProfile();
                this.settings = durable;
              }
            } catch {
              // An unreadable/ambiguous store cannot authorize the old
              // runtime. Retain the requested snapshot for explicit retry.
              if (!this.unloaded) this.settings = settings;
            }
          }
          throw error;
        }
        if (this.unloaded) return;
        // Persistence committed. Admission has remained fenced since the first
        // retirement; publish the persisted preferences before any fallible
        // teardown so recovery cannot resurrect the previous configuration.
        const before = this.settingsRuntimeBase;
        const documentChanged =
          JSON.stringify(before.attachments) !== JSON.stringify(settings.attachments);
        this.settingsApplyInterrupted = true;
        this.settings = settings;
        this.standaloneError = null;
        this.searchController.assertSourceRetirementSettled();
        const wasPaused = this.searchController.status().paused;
        this.searchController.configure(settings.enabled, settings.paused);
        if (this.unloaded) return;
        this.searchController.assertSourceRetirementSettled();
        if (
          repairing ||
          documentChanged ||
          before.ingestion.enabled !== settings.ingestion.enabled
        ) {
          await this.stopDenseHost();
        }
        if (this.unloaded) return;
        this.searchController.assertSourceRetirementSettled();
        if (repairing || JSON.stringify(before.ingestion) !== JSON.stringify(settings.ingestion))
          await this.stopIngestion();
        if (this.unloaded) return;
        this.searchController.assertSourceRetirementSettled();
        if (
          !repairing &&
          !documentChanged &&
          !settings.ingestion.enabled &&
          this.standalone &&
          !this.denseHost
        )
          this.attachDenseHost();
        if (repairing || JSON.stringify(before.advanced) !== JSON.stringify(settings.advanced)) {
          await this.stopAdvanced();
          this.searchController.assertSourceRetirementSettled();
          if (settings.advanced.enabled && this.layoutReady && !this.unloaded)
            await this.initializeAdvanced();
        }
        if (this.unloaded) return;
        this.searchController.assertSourceRetirementSettled();
        if (repairing || documentChanged || before.enabled !== settings.enabled) {
          this.lifecycleRevision++;
          await this.stopStandalone();
          await this.initializing;
          this.searchController.assertSourceRetirementSettled();
          if (settings.enabled && this.layoutReady && !this.unloaded)
            await this.initializeStandalone();
        } else if (
          this.standalone &&
          (wasPaused !== settings.paused || before.paused !== settings.paused)
        ) {
          if (settings.paused) this.standalone.cancel();
          else this.standalone.resume();
        }
        this.searchController.assertSourceRetirementSettled();
        this.standalone?.configureGraph(configuredGraph(settings.graph));
        this.settingsRuntimeBase = undefined;
        this.settingsApplyInterrupted = false;
      } finally {
        // A successful host retirement alone cannot reconcile a failed save
        // or partially applied runtime. Keep authority closed until retry.
        this.denseSettingsChanging = this.settingsRuntimeBase !== undefined;
        if (!this.denseSettingsChanging) this.searchController.endRuntimeSettingsChange();
      }
    });
    this.settingsQueue = task.catch(() => {});
    return task;
  }
  /** A deliberate disabled-only operation, serialized against restart and reload. */
  async purgeIndex(): Promise<number> {
    if (this.purgeInFlight) throw new StandaloneError('BUSY');
    if (this.unloaded || this.settings.enabled || this.standalone || this.initializing)
      throw new StandaloneError('LIFECYCLE_INVALID');
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter))
      throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
    const root = adapter.getBasePath();
    const key = resolve(root);
    if (pathBarriers.has(key)) throw new StandaloneError('BUSY');
    const job = this.purgeVerifiedDerivedIndex(root, this.rootId);
    this.purgeInFlight = job;
    // Protect even a fresh plugin reloaded while persisted settings are disabled
    // (no cached rootId yet). Acquire by trusted adapter root before first await.
    const barrier = job.then(
      () => undefined,
      () => undefined,
    );
    pathBarriers.set(key, barrier);
    void barrier.then(() => {
      if (this.purgeInFlight === job) this.purgeInFlight = undefined;
      if (pathBarriers.get(key) === barrier) pathBarriers.delete(key);
    });
    return job;
  }
  private async purgeVerifiedDerivedIndex(root: string, expectedRootId?: string): Promise<number> {
    const provider = await BoundedVaultReader.open(root, () =>
      this.app.vault.getMarkdownFiles().map((file) => file.path),
    );
    // Prior writer may still be closing after a disabled-state transition.
    await barriers.get(provider.rootId);
    if (
      this.unloaded ||
      this.settings.enabled ||
      this.standalone ||
      this.initializing ||
      (expectedRootId !== undefined && expectedRootId !== provider.rootId)
    )
      throw new StandaloneError('LIFECYCLE_INVALID');
    const dir = privateIndexPath(root, provider.rootId, this.manifest.id);
    return purgeDerivedIndex(dir, provider.rootId, dir);
  }
  async controlSearch(action: 'pause' | 'cancel' | 'resume' | 'rebuild'): Promise<void> {
    if (
      action === 'rebuild' &&
      !this.standalone &&
      this.settings.enabled &&
      !this.unloaded &&
      this.layoutReady
    ) {
      await this.initializeStandalone();
      return;
    }
    this.retireLifecycleOwner();
    const retiringHost = this.denseHost;
    const result = this.searchController.control(action, retiringHost);
    this.settingsTab?.invalidateEffectivePreview();
    if (!result.ok) {
      new Notice(`OKS: ${result.error}`);
      return;
    }
    try {
      await this.patchSettings((settings) => {
        settings.paused = action === 'pause' || action === 'cancel';
      });
    } catch {
      new Notice('OKS: settings could not be saved.');
    }
  }
  /** Legacy Advanced/probe workers independently reopen originals and cannot
   * yet prove current native scope before every physical read. Preserve their
   * historical implementation without admitting it in this host profile. */
  private legacySourceRouteAdmitted(): boolean {
    return false;
  }
  async ingestAdvancedActiveFile(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) throw new IngestError('SOURCE_REJECTED');
    const response = await this.ingestAdvancedPath(file.path);
    const blocks = response.source?.blocks.length ?? 0;
    new Notice(
      'OKS Advanced: ' +
        response.status +
        '; ' +
        blocks +
        ' blocks. Use verified results for source navigation.',
    );
  }
  /** Public opt-in action: only existing Obsidian TFile, never arbitrary host path. */
  async ingestAdvancedPath(path: string): Promise<IngestResponse> {
    if (!this.legacySourceRouteAdmitted()) throw new IngestError('ADVANCED_UNAVAILABLE');
    const sourceRevision = this.searchController.sourceAuthorityRevision();
    const sourceCurrent = () =>
      !this.denseSettingsChanging && this.searchController.sourceAuthorityCurrent(sourceRevision);
    const adapter = this.app.vault.adapter;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (
      !sourceCurrent() ||
      !this.layoutReady ||
      !this.settings.ingestion.enabled ||
      !(adapter instanceof FileSystemAdapter) ||
      !(file instanceof TFile) ||
      file.path !== path
    )
      throw new IngestError('SOURCE_REJECTED');
    const root = resolve(adapter.getBasePath());
    try {
      await ingestionBarriers.get(root);
    } catch {
      throw new IngestError('ADVANCED_UNAVAILABLE');
    }
    const cfg = { ...this.settings.ingestion };
    const allowed = (): boolean =>
      sourceCurrent() &&
      this.layoutReady &&
      this.settings.ingestion.enabled &&
      JSON.stringify(this.settings.ingestion) === JSON.stringify(cfg) &&
      this.app.vault.adapter === adapter &&
      this.app.vault.getAbstractFileByPath(path) === file &&
      file.path === path;
    if (!allowed()) throw new IngestError('ADVANCED_CANCELLED');
    const result = await this.advancedIngestion.ingest(cfg, root, this.manifest.id, path, allowed);
    if (!allowed()) throw new IngestError('ADVANCED_CANCELLED');
    return result;
  }
  /** Re-reads source bytes before returning any Advanced evidence to a caller. */
  async verifiedAdvancedResult(path: string): Promise<IngestResponse | null> {
    if (!this.legacySourceRouteAdmitted()) return null;
    const sourceRevision = this.searchController.sourceAuthorityRevision();
    const sourceCurrent = () =>
      !this.denseSettingsChanging && this.searchController.sourceAuthorityCurrent(sourceRevision);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!this.settings.ingestion.enabled || !sourceCurrent() || !(file instanceof TFile))
      return null;
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return null;
    try {
      await ingestionBarriers.get(resolve(adapter.getBasePath()));
    } catch {
      throw new IngestError('ADVANCED_UNAVAILABLE');
    }
    if (
      !sourceCurrent() ||
      !this.settings.ingestion.enabled ||
      this.app.vault.adapter !== adapter ||
      this.app.vault.getAbstractFileByPath(path) !== file
    )
      return null;
    await this.advancedIngestion.recover(resolve(adapter.getBasePath()), this.manifest.id);
    const allowed = () =>
      sourceCurrent() &&
      this.settings.ingestion.enabled &&
      this.app.vault.adapter === adapter &&
      this.app.vault.getAbstractFileByPath(path) === file &&
      file.path === path;
    const result = await this.advancedIngestion.verified(path, allowed);
    return allowed() ? result : null;
  }
  async indexAdvancedActiveFile(rebuild = false): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) throw new ModelError('SOURCE_REJECTED');
    await this.indexAdvancedPath(file.path, rebuild);
    new Notice('OKS Advanced: real BGE-M3 index committed for ' + file.name);
  }
  async indexAdvancedPath(path: string, rebuild = false): Promise<void> {
    if (!this.legacySourceRouteAdmitted()) throw new ModelError('MODEL_UNAVAILABLE');
    const sourceRevision = this.searchController.sourceAuthorityRevision();
    const sourceCurrent = () =>
      !this.denseSettingsChanging && this.searchController.sourceAuthorityCurrent(sourceRevision);
    const adapter = this.app.vault.adapter;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (
      !sourceCurrent() ||
      !this.layoutReady ||
      !this.settings.ingestion.enabled ||
      !(adapter instanceof FileSystemAdapter) ||
      !(file instanceof TFile) ||
      file.path !== path
    )
      throw new ModelError('SOURCE_REJECTED');
    const root = resolve(adapter.getBasePath());
    try {
      await ingestionBarriers.get(root);
    } catch {
      throw new ModelError('MODEL_UNAVAILABLE');
    }
    if (
      !sourceCurrent() ||
      !this.settings.ingestion.enabled ||
      this.app.vault.adapter !== adapter ||
      this.app.vault.getAbstractFileByPath(path) !== file
    )
      throw new ModelError('SOURCE_STALE');
    const cfg = { ...this.settings.ingestion };
    const authorized = () =>
      sourceCurrent() &&
      this.layoutReady &&
      this.settings.ingestion.enabled &&
      JSON.stringify(this.settings.ingestion) === JSON.stringify(cfg) &&
      this.app.vault.getAbstractFileByPath(path) === file &&
      file.path === path;
    const verified = await this.verifiedAdvancedResult(path);
    if (!authorized()) throw new ModelError('SOURCE_STALE');
    if (!verified) await this.ingestAdvancedPath(path);
    if (!authorized()) throw new ModelError('SOURCE_STALE');
    await this.advancedRetrieval.index(cfg, root, this.manifest.id, path, authorized, rebuild);
    if (!authorized()) throw new ModelError('MODEL_CANCELLED');
  }
  async searchAdvanced(request: RetrievalRequest): Promise<RetrievalResponse> {
    if (!this.legacySourceRouteAdmitted()) throw new ModelError('MODEL_UNAVAILABLE');
    const sourceRevision = this.searchController.sourceAuthorityRevision();
    const sourceCurrent = () =>
      !this.denseSettingsChanging && this.searchController.sourceAuthorityCurrent(sourceRevision);
    const adapter = this.app.vault.adapter;
    if (
      !sourceCurrent() ||
      !this.layoutReady ||
      !this.settings.ingestion.enabled ||
      !(adapter instanceof FileSystemAdapter)
    )
      throw new ModelError('MODEL_UNAVAILABLE');
    const root = resolve(adapter.getBasePath());
    try {
      await ingestionBarriers.get(root);
    } catch {
      throw new ModelError('MODEL_UNAVAILABLE');
    }
    if (!sourceCurrent() || !this.settings.ingestion.enabled || this.app.vault.adapter !== adapter)
      throw new ModelError('MODEL_UNAVAILABLE');
    const cfg = { ...this.settings.ingestion };
    const authorized = (path: string): boolean =>
      this.layoutReady &&
      sourceCurrent() &&
      this.settings.ingestion.enabled &&
      JSON.stringify(this.settings.ingestion) === JSON.stringify(cfg) &&
      this.app.vault.getAbstractFileByPath(path) instanceof TFile;
    const result = await this.advancedRetrieval.search(
      cfg,
      root,
      this.manifest.id,
      request,
      authorized,
      sourceCurrent,
    );
    if (!sourceCurrent() && result.status !== 'failed') throw new ModelError('MODEL_CANCELLED');
    return result;
  }
  openAdvancedSearch(): void {
    if (!this.legacySourceRouteAdmitted()) {
      new Notice('OKS Advanced: MODEL_UNAVAILABLE');
      return;
    }
    if (!this.settings.ingestion.enabled) {
      new Notice('Enable Advanced document ingestion first.');
      return;
    }
    new AdvancedSearchModal(
      this.app,
      (request) => this.searchAdvanced(request),
      (hit) => this.openAdvancedHit(hit),
      () => this.cancelAdvancedWork(),
      () => JSON.stringify(this.advancedRetrieval.snapshot()),
    ).open();
  }
  async openAdvancedHit(hit: AdvancedEvidenceHit): Promise<void> {
    if (!this.legacySourceRouteAdmitted()) throw new ModelError('MODEL_UNAVAILABLE');
    const sourceRevision = this.searchController.sourceAuthorityRevision();
    const sourceCurrent = () =>
      !this.denseSettingsChanging && this.searchController.sourceAuthorityCurrent(sourceRevision);
    const path = hit.vaultRelativeReference,
      file = this.app.vault.getAbstractFileByPath(path);
    const adapter = this.app.vault.adapter;
    if (!(file instanceof TFile) || !(adapter instanceof FileSystemAdapter) || !sourceCurrent())
      throw new ModelError('SOURCE_STALE');
    const authorized = () =>
      sourceCurrent() &&
      this.settings.ingestion.enabled &&
      this.app.vault.getAbstractFileByPath(path) === file &&
      file.path === path;
    await this.advancedRetrieval.verifyHit(hit, path, authorized);
    const root = await trustedVaultRoot(resolve(adapter.getBasePath()));
    const source = await readSource(root, path);
    if (source.sha256 !== hit.sourceSha256 || !authorized()) throw new ModelError('SOURCE_STALE');
    const loc = hit.sourceLocators[0];
    if (!loc || loc.sourceVersion !== source.sha256) throw new ModelError('EVIDENCE_INVALID');
    if (loc.locatorKind === 'markdown') {
      if (
        loc.byteStart === null ||
        loc.byteEnd === null ||
        loc.lineStart === null ||
        loc.lineEnd !== loc.lineStart
      )
        throw new ModelError('EVIDENCE_INVALID');
      const excerpt = new TextDecoder('utf-8', { fatal: true }).decode(
        source.bytes.subarray(loc.byteStart, loc.byteEnd),
      );
      if (excerpt !== hit.originalExcerpt) throw new ModelError('EVIDENCE_INVALID');
    } else if (loc.locatorKind !== 'native' || !loc.nativeItemRef)
      throw new ModelError('EVIDENCE_INVALID');
    const leaf = this.app.workspace.getLeaf('tab');
    if (!authorized()) throw new ModelError('SOURCE_STALE');
    await leaf.openFile(file, { active: true });
    await this.advancedRetrieval.verifyHit(hit, path, authorized);
    if (loc.locatorKind === 'markdown') {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || view.file !== file)
        throw new ModelError('NAVIGATION_REJECTED');
      const sourceText = new TextDecoder('utf-8', { fatal: true }).decode(source.bytes);
      if (view.editor.getValue().replace(/\r\n|\r/g, '\n') !== sourceText.replace(/\r\n|\r/g, '\n'))
        throw new ModelError('SOURCE_STALE');
      const prefix = new TextDecoder('utf-8', { fatal: true }).decode(
        source.bytes.subarray(0, loc.byteStart!),
      );
      const line = loc.lineStart! - 1,
        ch = prefix.split(/\r\n|\r|\n/).at(-1)!.length;
      if (!authorized()) throw new ModelError('SOURCE_STALE');
      view.editor.setSelection({ line, ch }, { line, ch: ch + hit.originalExcerpt.length });
      if (!authorized()) throw new ModelError('SOURCE_STALE');
      view.editor.scrollIntoView(
        { from: { line, ch }, to: { line, ch: ch + hit.originalExcerpt.length } },
        true,
      );
    }
    // PDF/DOCX: preserve the true native locator in the result; Obsidian's
    // public file-open API cannot guarantee page/cell navigation for DOCX.
  }
  async cancelAdvancedWork(): Promise<void> {
    await this.advancedRetrieval.stop();
  }
  private stopIngestion(): Promise<void> {
    // Both concrete managers must drain even when one rejects.
    const stopping = Promise.allSettled([
      Promise.resolve().then(() => this.advancedRetrieval.releaseStorage()),
      Promise.resolve().then(() => this.advancedIngestion.stop()),
    ]).then((results) => {
      if (results.some((result) => result.status === 'rejected'))
        throw new IngestError('ADVANCED_UNAVAILABLE');
    });
    return this.trackStorageDrain(stopping);
  }
  private trackStorageDrain(stopping: Promise<void>, rootPath?: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (rootPath === undefined && !(adapter instanceof FileSystemAdapter)) return stopping;
    const key = rootPath ?? resolve((adapter as FileSystemAdapter).getBasePath());
    return trackReloadDrain(ingestionBarriers, key, stopping);
  }
  private stopAdvanced(): Promise<void> {
    const stopping = this.advancedHealth.stop();
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return stopping;
    const key = resolve(adapter.getBasePath());
    return trackReloadDrain(advancedBarriers, key, stopping);
  }
  private async advancedAdmissionAllowed(): Promise<boolean> {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      try {
        await advancedBarriers.get(resolve(adapter.getBasePath()));
      } catch {
        this.advancedHealth.blockOnPriorShutdown();
        return false;
      }
    }
    return !this.unloaded && this.settings.advanced.enabled;
  }
  /** Advanced is an independent explicit opt-in; a healthy transport is not a dense-ready leg. */
  private initializeAdvanced(): Promise<void> {
    if (!this.layoutReady || this.unloaded || !this.settings.advanced.enabled)
      return Promise.resolve();
    if (this.advancedStartup) return this.advancedStartup;
    const config = { ...this.settings.advanced };
    this.advancedStartup = (async () => {
      if (
        (await this.advancedAdmissionAllowed()) &&
        JSON.stringify(config) === JSON.stringify(this.settings.advanced)
      )
        await this.advancedHealth.start(config);
    })().finally(() => {
      this.advancedStartup = undefined;
    });
    return this.advancedStartup;
  }
  async checkAdvancedHealth(): Promise<void> {
    if (this.unloaded || !this.settings.advanced.enabled) return;
    await this.advancedStartup;
    if (await this.advancedAdmissionAllowed())
      await this.advancedHealth.start(this.settings.advanced);
  }
  private initializeStandalone(): Promise<void> {
    if (this.initializing) return this.initializing;
    if (this.unloaded || !this.settings.enabled || this.standalone) return Promise.resolve();
    const revision = this.lifecycleRevision;
    this.initializing = this.startStandalone(revision).finally(() => {
      this.initializing = undefined;
    });
    return this.initializing;
  }
  /** Native retirement is irreversible. Reserve the existing handoff before
   * calling any host or controller observer; restart on the existing settings
   * queue only after the exact startup and physical shutdown have settled. */
  private retireNativeExclusions(
    lease: NativeExclusionLease,
    reason: NativeExclusionRetirement,
  ): void {
    if (this.nativeExclusions !== lease || this.unloaded) return;
    const retiredRevision = ++this.lifecycleRevision;
    const startup = this.initializing;
    const closing = this.stopStandalone(true);
    const settled = Promise.all([startup, closing]);
    void settled.catch(() => {});
    const task = this.settingsQueue.then(async () => {
      await settled;
      this.searchController.assertSourceRetirementSettled();
      if (this.unloaded || !this.layoutReady || !this.settings.enabled) return;
      // A broken matcher or missed event is not a license to spin creating
      // new owners. Require explicit rebuild after verified repair.
      if (reason === 'event') await this.initializeStandalone();
      else {
        this.standaloneError = 'SEARCH_SCOPE_INVALID';
        this.searchController.configure(
          this.settings.enabled,
          this.settings.paused,
          this.standaloneError,
        );
      }
    });
    this.settingsQueue = task.catch(() => {
      if (!this.unloaded && this.lifecycleRevision === retiredRevision && !this.standalone) {
        this.standaloneError = 'INTERNAL_FAILURE';
        this.searchController.configure(
          this.settings.enabled,
          this.settings.paused,
          this.standaloneError,
        );
      }
    });
  }
  /** One captured native matcher, including live host/adapter identity. */
  private captureNativeExclusions(
    adapter: FileSystemAdapter,
    root: string,
  ): NativeExclusionLease & { readonly rootPath: string } {
    const app = this.app,
      vault = app.vault,
      metadata = app.metadataCache;
    const current = () =>
      this.app === app &&
      app.vault === vault &&
      app.metadataCache === metadata &&
      vault.adapter === adapter &&
      adapter.getBasePath() === root;
    let lease: (NativeExclusionLease & { readonly rootPath: string }) | undefined;
    const captured = captureNativeExclusions(
      {
        get vault() {
          return current() ? vault : undefined;
        },
        get metadataCache() {
          return current() ? metadata : undefined;
        },
      },
      { version: apiVersion, desktop: Platform.isDesktopApp, linux: process.platform === 'linux' },
      (reason) => {
        if (lease) this.retireNativeExclusions(lease, reason);
      },
    );
    lease = Object.freeze({ ...captured, rootPath: resolve(root) });
    return lease;
  }
  private currentNativeScopeId(): string | undefined {
    const lease = this.nativeExclusions,
      reader = this.sourceReader;
    return lease &&
      reader &&
      lease.scope.current() &&
      this.nativeExclusions === lease &&
      this.sourceReader === reader
      ? reader.rootId
      : undefined;
  }
  private nativePathAllowed(path: string): boolean {
    const lease = this.nativeExclusions;
    return !!lease && lease.scope.allows(path) && this.nativeExclusions === lease;
  }
  private async startStandalone(revision: number): Promise<void> {
    const valid = (): boolean =>
      !this.unloaded && this.settings.enabled && revision === this.lifecycleRevision;
    const adapter = this.app.vault.adapter;
    let exclusions: (NativeExclusionLease & { readonly rootPath: string }) | undefined;
    try {
      if (!(adapter instanceof FileSystemAdapter))
        throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
      const root = adapter.getBasePath();
      await pathBarriers.get(resolve(root));
      if (!valid()) return;
      // Install the exact lease before asynchronous reader creation. A
      // callback during capture itself fails capture before any source I/O.
      exclusions = this.captureNativeExclusions(adapter, root);
      if (!valid()) {
        exclusions.dispose();
        return;
      }
      this.nativeExclusions = exclusions;
      const live = () =>
        valid() && this.nativeExclusions === exclusions && exclusions!.scope.current();
      const documentConfig = this.settings.attachments?.enabled
        ? structuredClone(this.settings.attachments)
        : undefined;
      const provider = await BoundedVaultReader.openWithScope(
        root,
        () =>
          documentConfig
            ? this.app.vault
                .getFiles()
                .filter((file) => validDocumentPath(file.path))
                .map((file) => file.path)
            : this.app.vault.getMarkdownFiles().map((file) => file.path),
        exclusions.scope,
        !!documentConfig,
      );
      if (!live()) return;
      this.rootId = provider.rootId;
      await barriers.get(provider.rootId);
      if (!live()) return;
      await pathBarriers.get(resolve(root));
      if (!live()) return;
      const store = await GenerationStore.open(
        privateIndexPath(root, provider.rootId, this.manifest.id),
        provider.rootId,
      );
      if (!live()) return;
      let attachments: AttachmentPort | undefined;
      if (documentConfig) {
        try {
          const trusted = await trustedVaultRoot(root);
          if (trusted.id !== provider.rootId) throw new StandaloneError('VAULT_IDENTITY_CHANGED');
          if (!live()) return;
          attachments = createVerifiedAttachmentPort(trusted, this.manifest.id, documentConfig);
        } catch {
          if (!live()) return;
          const unavailable = async () => {
            throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
          };
          attachments = { parse: unavailable, verify: unavailable, close: async () => {} };
        }
      }
      const parser = new WorkerMarkdownParser(
        join(root, this.app.vault.configDir, 'plugins', this.manifest.id, 'standalone-worker.js'),
      );
      let engine: StandaloneEngine;
      try {
        engine = new StandaloneEngine(
          provider,
          store,
          parser,
          undefined,
          undefined,
          attachments,
          documentConfig
            ? obsidianAttachmentLinks(this.app, (path) => live() && exclusions!.scope.allows(path))
            : undefined,
        );
      } catch (error) {
        await Promise.allSettled([parser.close(), attachments?.close()]);
        throw error;
      }
      // Worker construction is an effectful boundary.
      if (!live()) {
        await engine.close();
        return;
      }
      this.standalone = engine;
      this.navigator = obsidianNavigator(
        this.app,
        provider,
        () => !live() || this.searchController.sharedAuthorityTransition(),
        () => !live() || this.searchController.basicNavigationTransition(),
        (hit) => engine.verifyAttachmentHit(hit),
      );
      this.sourceReader = provider;
      // A scoped inventory is never historical full-domain lifecycle proof.
      // Keep that optional owner unavailable rather than opening a second reader.
      this.attachDenseHost();
      this.searchController.attach(engine);
      await engine.start();
      if (!live()) return;
      this.standaloneError = null;
      if (this.settings.paused) engine.cancel();
      if (!this.denseSettingsChanging) engine.configureGraph(configuredGraph(this.settings.graph));
    } catch (error) {
      if (!valid()) return; // exact retirement already owns shutdown/recovery
      const code = error instanceof StandaloneError ? error.code : 'INITIALIZATION_FAILED';
      try {
        await this.stopStandalone(false, true);
      } catch {
        /* retained failed physical barrier remains authoritative */
      }
      if (valid()) {
        this.standaloneError = code;
        this.searchController.configure(this.settings.enabled, this.settings.paused, code);
      }
    }
  }
  private attachDenseHost(): void {
    const engine = this.standalone,
      reader = this.sourceReader,
      adapter = this.app.vault.adapter;
    if (
      !engine ||
      !reader ||
      this.denseHost ||
      this.unloaded ||
      !this.settings.enabled ||
      this.settings.ingestion.enabled ||
      this.settings.attachments?.enabled ||
      !(adapter instanceof FileSystemAdapter)
    )
      return;
    this.denseHost = new ApiDenseHost(
      engine,
      resolve(adapter.getBasePath()),
      reader.rootId,
      this.manifest.id,
      {
        config: () => this.settings.ai.embedding,
        admitStorage: async () => {
          await ingestionBarriers.get(resolve(adapter.getBasePath()));
        },
        enabled: () =>
          this.denseUi.authority.ownershipVisible() &&
          !this.unloaded &&
          !this.denseSettingsChanging &&
          this.settings.enabled &&
          !this.settings.paused &&
          !this.settings.ingestion.enabled &&
          !this.settings.attachments?.enabled &&
          this.standalone === engine &&
          this.sourceReader === reader &&
          this.app.vault.adapter === adapter &&
          this.nativeExclusions?.scope.current() === true,
        allowedPath: (path) => {
          if (!this.nativePathAllowed(path)) return false;
          const file = this.app.vault.getAbstractFileByPath(path);
          return (
            file instanceof TFile &&
            file.path === path &&
            this.sourceReader === reader &&
            this.standalone === engine &&
            this.nativePathAllowed(path)
          );
        },
      },
      Date.now,
      {
        selected: () => this.embeddingPolicyHost.selected(),
        policy: this.embeddingPolicyHost,
        credentials: this.aiCredential,
        gate: this.aiPolicyGate,
        admit: () => this.searchController.embeddingAdmissionAvailable(),
      },
    );
  }
  private reserveDenseClose(rootPath = this.nativeExclusions?.rootPath): {
    start: () => void;
    drain: Promise<void>;
  } {
    const host = this.denseHost;
    if (!host) return { start: () => {}, drain: Promise.resolve() };
    // Reserve the barrier and detach the exact owner before any callback:
    // abort callbacks can synchronously unload or instantiate a replacement.
    let complete!: (value: PromiseLike<void>) => void, fail!: (error: unknown) => void;
    const reserved = new Promise<void>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    const drain = this.trackStorageDrain(reserved, rootPath);
    this.denseHost = undefined;
    let started = false;
    return {
      drain,
      start: () => {
        if (started) return;
        started = true;
        try {
          complete(host.close());
        } catch (error) {
          fail(error);
        }
      },
    };
  }
  private async stopDenseHost(): Promise<void> {
    const close = this.reserveDenseClose();
    close.start();
    await close.drain;
  }
  private async stopStandalone(nativeRetirement = false, fromStartup = false): Promise<void> {
    const navigator = this.navigator,
      engine = this.standalone,
      reader = this.sourceReader,
      rootId = reader?.rootId;
    const exclusions = this.nativeExclusions,
      startup = fromStartup ? undefined : this.initializing;
    this.nativeExclusions = undefined;
    this.navigator = undefined;
    this.sourceReader = undefined;
    this.standalone = undefined;
    // Reserve the existing source-owner barrier before disposal, abort
    // callbacks, observer notification or any physical drain.
    const hasSourceOwner = !!exclusions || !!engine || !!navigator || !!reader;
    let complete!: (value: PromiseLike<void>) => void;
    const closing = hasSourceOwner
      ? new Promise<void>((resolve) => {
          complete = resolve;
        })
      : Promise.resolve();
    if (hasSourceOwner && rootId) trackReloadDrain(barriers, rootId, closing);
    // Startup can retire before its rootId is available, or while the
    // worker/store is being constructed. Fence replacement by path as well.
    if (exclusions) trackReloadDrain(pathBarriers, exclusions.rootPath, closing);
    let failure = false,
      leaseFailure = false;
    try {
      exclusions?.dispose();
    } catch {
      failure = true;
      leaseFailure = true;
    }
    if (nativeRetirement) {
      try {
        this.searchController.invalidateSource([]);
      } catch {
        failure = true;
      }
    }
    const lifecycle = this.reserveLifecycleClose();
    const dense = this.reserveDenseClose(exclusions?.rootPath);
    const drain = dense.drain.catch(() => {
      /* optional AI storage barrier remains closed */
    });
    try {
      this.searchController.detach();
    } catch {
      failure = true;
    }
    this.settingsTab?.invalidateEffectivePreview();
    try {
      navigator?.dispose();
    } catch {
      failure = true;
    }
    dense.start();
    if (hasSourceOwner) {
      const settle = async (action: () => void | Promise<void>): Promise<void> => {
        await action();
      };
      complete(
        Promise.allSettled([
          settle(() => engine?.close()),
          settle(() => navigator?.drainDisposed()),
          settle(() =>
            reader?.hardSearchScope && 'current' in reader.hardSearchScope
              ? reader.drainRetired()
              : undefined,
          ),
          settle(() => startup),
        ]).then(async (results) => {
          // A reentrant native retirement can join the synchronous source
          // wave that invoked it. Its running flag is not a failed obligation.
          // Observe the existing ledger only after that wave and the exact
          // physical owner have settled; retain all genuine failures.
          if (nativeRetirement) await this.searchController.drainSourceRetirement();
          if (
            leaseFailure ||
            (nativeRetirement && failure) ||
            results.some((result) => result.status === 'rejected')
          )
            throw new StandaloneError('INTERNAL_FAILURE');
        }),
      );
    }
    lifecycle.start();
    void lifecycle.drain.catch(() => {});
    const results = await Promise.allSettled(nativeRetirement ? [closing] : [closing, drain]);
    if (failure || results.some((result) => result.status === 'rejected'))
      throw new StandaloneError('INTERNAL_FAILURE');
  }
  private startLifecycleOwner(reader: BoundedVaultReader, root: string, revision: number): void {
    const vault = this.app.vault,
      adapter = vault.adapter;
    if (
      !(adapter instanceof FileSystemAdapter) ||
      this.unloaded ||
      this.sourceReader !== reader ||
      adapter.getBasePath() !== root ||
      this.lifecycleOwner ||
      this.settings.effectivePolicy
    )
      return;
    const owner = new NativeLifecycleOwner(this.markingTracker);
    const rootPath = resolve(root),
      pluginId = this.manifest.id;
    const key = JSON.stringify([rootPath, pluginId]);
    const binding = { owner, key, revision: hash(randomUUID()) };
    this.lifecycleOwner = binding;
    const rulesRevision = hash(JSON.stringify(this.settings.markingRules ?? null));
    // Optional restoration may wait for a prior lifecycle drain, never for
    // Basic Search. Capture the owner before any asynchronous work begins.
    void owner
      .start({
        context: {
          rootId: reader.rootId,
          scopeId: reader.rootId,
          rulesRevision,
          host: this,
          session: {},
        },
        reader,
        rootPath,
        pluginId,
        priorDrain: lifecycleBarriers.get(key),
        current: () =>
          !this.unloaded &&
          this.layoutReady &&
          this.settings.enabled &&
          !this.denseSettingsChanging &&
          this.lifecycleRevision === revision &&
          this.sourceReader === reader &&
          this.app.vault === vault &&
          vault.adapter === adapter &&
          adapter.getBasePath() === root &&
          this.manifest.id === pluginId &&
          hash(JSON.stringify(this.settings.markingRules ?? null)) === rulesRevision &&
          this.lifecycleOwner === binding,
        resolveNativeOwner: (path) => {
          const file = vault.getAbstractFileByPath(path);
          return file instanceof TFile && file.path === path ? file : null;
        },
      })
      .catch(() => {
        /* any failed release remains in the owner's drain */
      });
  }
  /** Host command only: preview and confirmation stay bound to one native owner. */
  private async openInitialBaselinePreview(): Promise<void> {
    if (this.unloaded || this.baselineModal || this.baselineOpening) return;
    const owner = this.lifecycleOwner?.owner,
      ru = settingsLocale(getLanguage()) === 'ru';
    const notify = (code: string) => {
      if (!this.unloaded)
        try {
          new Notice(baselineNotice(ru, code));
        } catch {
          /* optional UI */
        }
    };
    if (!owner) {
      notify('unavailable');
      return;
    }
    this.baselineOpening = true;
    try {
      const readiness = owner.readiness();
      if (readiness !== 'fresh' && readiness !== 'uninitialized') {
        notify(readiness === 'admitted' ? 'already-admitted' : readiness);
        return;
      }
      const result = await owner.prepareBaselinePreview();
      if (!result.ok) {
        notify(result.reason);
        return;
      }
      if (
        this.unloaded ||
        this.lifecycleOwner?.owner !== owner ||
        owner.baselinePreviewRemainingMs(result.preview) <= 0
      ) {
        owner.cancelBaselinePreviewOutcome(result.preview);
        notify('retired');
        return;
      }
      const modal = new InitialBaselineModal(this.app, owner, result.preview, ru, notify, () => {
        if (this.baselineModal === modal) this.baselineModal = undefined;
      });
      this.baselineModal = modal;
      try {
        modal.open();
      } catch {
        owner.cancelBaselinePreviewOutcome(result.preview);
        this.baselineModal = undefined;
        notify('verification-failed');
      }
    } catch {
      owner.retire();
      void owner.close().catch(() => {});
      notify('verification-failed');
    } finally {
      this.baselineOpening = false;
    }
  }
  private retireLifecycleOwner(): void {
    const owner = this.lifecycleOwner?.owner;
    owner?.retire();
    try {
      this.baselineModal?.close();
    } catch {
      /* optional UI cannot block retirement */
    }
    void owner?.close().catch(() => {});
  }
  private reserveLifecycleClose(): { start: () => void; drain: Promise<void> } {
    const binding = this.lifecycleOwner;
    this.lifecycleOwner = undefined;
    if (!binding) return { start: () => {}, drain: Promise.resolve() };
    const { owner, key } = binding;
    let begin!: (value: PromiseLike<void>) => void, fail!: (reason: unknown) => void;
    const drain = new Promise<void>((resolve, reject) => {
      begin = resolve;
      fail = reject;
    });
    const prior = lifecycleBarriers.get(key);
    // Retain a previous drain, including failure, rather than overwriting it
    // with an owner that never obtained the underlying lock.
    publishDrain(
      lifecycleBarriers,
      key,
      Promise.all([prior, drain]).then(() => undefined),
    );
    owner.retire();
    try {
      this.baselineModal?.close();
    } catch {
      /* optional UI cannot block drain */
    }
    let started = false;
    return {
      drain,
      start: () => {
        if (started) return;
        started = true;
        try {
          begin(owner.close());
        } catch (error) {
          fail(error);
        }
      },
    };
  }
  private async runProbe(): Promise<void> {
    if (this.unloaded) return;
    if (!this.legacySourceRouteAdmitted()) {
      new Notice('Synthetic probe: SEARCH_SCOPE_RESTRICTED');
      return;
    }
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      new Notice('Synthetic probe: UNSUPPORTED_FILESYSTEM');
      return;
    }
    await this.controller?.run(
      { ...this.settings.probe },
      {
        root: adapter.getBasePath(),
        verifyNote: () => {
          if (this.unloaded) throw new Error('FIXTURE_REJECTED');
          const file = this.app.vault.getAbstractFileByPath(FIXTURE_PATH);
          if (!(file instanceof TFile)) throw new Error('FIXTURE_REJECTED');
          if (file.path !== FIXTURE_PATH) throw new Error('FIXTURE_REJECTED');
        },
      },
    );
  }
  onunload(): void {
    if (this.unloaded) return;
    // Commit one irreversible terminal boundary across all search authorities
    // before any host, abort, view or observer callback is allowed to run.
    this.unloaded = true;
    this.lifecycleRevision++;
    this.denseUi.authority.sealTerminal();
    this.searchController.sealTerminal();
    // Reserve the exact source handoff before any effectful terminal observer.
    void this.stopStandalone().catch(() => {
      console.warn('PLUGIN_UNLOAD_CLEANUP_FAILED');
    });
    this.baselineModal = undefined;
    this.markingTracker.clear();
    const cleanup = (action: () => void): void => {
      try {
        action();
      } catch {
        console.warn('PLUGIN_UNLOAD_CLEANUP_FAILED');
      }
    };
    cleanup(() => this.navigator?.dispose());
    this.denseUi.authority.batch(() => {
      cleanup(() => this.denseMachine.dispose());
      cleanup(() => this.denseUi.dispose());
      cleanup(() => this.searchController.dispose());
    });
    cleanup(() => this.resultModal?.close());
    this.resultModal = undefined;
    void this.controller?.unload().catch(() => {
      console.warn('PLUGIN_UNLOAD_CLEANUP_FAILED');
    });
    cleanup(() => this.chatSettings?.close());
    this.chatSettings = undefined;
    cleanup(() => this.app.workspace.detachLeavesOfType(CHAT_VIEW));
    cleanup(() => this.app.workspace.detachLeavesOfType(SEARCH_VIEW));
    void this.stopAdvanced().catch(() => {
      /* failed barrier remains closed to reload */
    });
    void this.stopIngestion().catch(() => {
      /* failed shutdown denies new ingestion */
    });
    this.controller = undefined;
  }
}
