import { reloadBarrierMap, publishDrain, trackReloadDrain } from './reload-barrier';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  GenerationPolicyHost,
  ProcessingPolicyHost,
  RerankPolicyHost,
  type FreshLifecycleObserver,
  type GenerationPolicyHostState,
} from './ai/generation-policy-host';
import { GenerationCredentialAuthority } from './ai/generation-credential';
import { GenerationPolicyGate, type ProcessingPolicyInput } from './ai/generation-policy';
import {
  constructPolicyHostState,
  policyHostSelected,
  type PolicyHostConfiguration,
  type PolicyHostRuntime,
} from './ai/host-policy-input';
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
import { AdvancedHostLifecycle, stopAdvancedIngestion } from './search/advanced-host-lifecycle';
import { AdvancedIngestionManager } from './advanced/manager';
import { AdvancedRetrievalManager } from './advanced/retrieval-manager';
import { AdvancedSearchModal } from './advanced/search-modal';
import { ModelError } from './advanced/model-protocol';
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
  Notice,
  Plugin,
  TFile,
  type TAbstractFile,
} from 'obsidian';
import { ProbeController } from './controller';
import { ResultModal } from './search/probe-result-modal';
import { FIXTURE_PATH } from './protocol';
import { Supervisor } from './supervisor';
import { StandaloneEngine } from './standalone/engine';
import { StandaloneHostLifecycleOwner } from './standalone/host-lifecycle-owner';
import { BoundedVaultReader, privateIndexPath } from './standalone/source';
import { hash, StandaloneError, type EvidenceHit } from './standalone/contracts';
import { SearchController, StandaloneApi } from './search/controller';
import { purgeDerivedIndex } from './search/purge';
import { defaultSettings, parseSettings, type SearchSettings } from './search/settings';
import { configuredGraph } from './search/graph-settings';
import { SearchSettingsTab } from './search/settings-tab';
import { SearchView, SEARCH_VIEW } from './search/view';
import { ChatView, CHAT_VIEW } from './search/chat-view';
import { ChatSettingsModal } from './search/chat-settings-modal';
import { editorChatScope } from './search/chat-native-scope';
import * as hostPresentation from './search/host-presentation';
import { settingsLocale } from './search/settings-i18n';
import { registerCoreCommands, registerAdvancedCommands } from './search/host-commands';
import { nativeSourceObligations, registerNativeSourceEvents } from './search/host-source-events';
import { verifySpan, type SourceNavigator } from './search/navigation';
import { SettingsLifecycleQueue } from './search/settings-lifecycle-queue';
import { enqueueSettingsTransaction } from './search/settings-transaction';
import { persistQueuedSettings } from './search/settings-persistence';
import { startNativeStandalone } from './search/standalone-host-startup';
import { stopNativeStandalone } from './search/standalone-host-retirement';
import {
  legacySourceRouteAdmitted,
  ingestLegacyAdvanced,
  verifiedLegacyAdvanced,
  indexLegacyAdvanced,
  searchLegacyAdvanced,
  type LegacyAdvancedPort,
} from './search/legacy-advanced-routes';
import { openLegacyAdvancedHit } from './search/legacy-advanced-navigation';
import {
  captureNativeHostLease,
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

export default class SyntheticEvidencePlugin extends Plugin {
  settings: SearchSettings = defaultSettings();
  private readonly standaloneHost = new StandaloneHostLifecycleOwner<
    StandaloneEngine,
    BoundedVaultReader,
    SourceNavigator<TFile>,
    NativeExclusionLease & { readonly rootPath: string }
  >();
  private get navigator(): SourceNavigator<TFile> | undefined {
    return this.standaloneHost.sourceNavigator;
  }
  private set navigator(navigator: SourceNavigator<TFile> | undefined) {
    this.standaloneHost.replaceNavigator(navigator);
  }
  private chatSettings?: ChatSettingsModal;
  private settingsTab?: SearchSettingsTab;
  private readonly presentation = new hostPresentation.HostPresentation(
    this,
    () => this.app.workspace,
  );
  private retiringNavigator?: SourceNavigator<TFile>;
  private get sourceReader(): BoundedVaultReader | undefined {
    return this.standaloneHost.sourceReader;
  }
  /** The one native exclusion authority for the current source owner. */
  private get nativeExclusions():
    (NativeExclusionLease & { readonly rootPath: string }) | undefined {
    return this.standaloneHost.nativeExclusions;
  }
  private readonly markingTracker = new NewMaterialTracker<TFile>();
  private lifecycleOwner?: { owner: NativeLifecycleOwner<TFile>; key: string; revision: string };
  private baselineModal?: InitialBaselineModal;
  private baselineOpening = false;
  private denseHost?: ApiDenseHost;
  private denseSettingsChanging = false;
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
  private get initializing(): Promise<void> | undefined {
    return this.standaloneHost.initializing;
  }
  private layoutReady = false;
  private get lifecycleRevision(): number {
    return this.standaloneHost.lifecycleRevision;
  }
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
  private readonly settingsLifecycleQueue = new SettingsLifecycleQueue();
  private get settingsQueue(): Promise<void> {
    return this.settingsLifecycleQueue.settled;
  }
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
  private readonly advancedLifecycle = new AdvancedHostLifecycle({
    health: this.advancedHealth,
    barriers: advancedBarriers,
    adapter: () => {
      const adapter = this.app.vault.adapter;
      return adapter instanceof FileSystemAdapter ? adapter : undefined;
    },
    layoutReady: () => this.layoutReady,
    unloaded: () => this.unloaded,
    preference: () => this.settings.advanced,
  });
  private get advancedStartup(): Promise<void> | undefined {
    return this.advancedLifecycle.startup;
  }
  // Cloud selection is never a local pilot. Actual profile admission is a
  // later provider-specific gate; a configured URL cannot issue a profile.
  private readonly generationPolicyHost = new GenerationPolicyHost(
    () => policyHostSelected(this.settings.ai.generation),
    () => this.standalone,
    (input) => this.policyHostState(input),
    this.lifecycleObserver,
  );
  private readonly rerankPolicyHost = new RerankPolicyHost(
    () => policyHostSelected(this.settings.ai.reranking),
    () => this.standalone,
    (input) => this.policyHostState(input),
    this.lifecycleObserver,
  );
  private readonly embeddingPolicyHost = new ProcessingPolicyHost<'embedding'>(
    () => policyHostSelected(this.settings.ai.embedding),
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
    const preference = this.settings.ai[input.role];
    const reader = this.sourceReader;
    const configuration: PolicyHostConfiguration = {
      preference,
      markingRules: () => this.settings.markingRules,
      effectivePolicy: () => this.settings.effectivePolicy,
    };
    const runtime: PolicyHostRuntime = {
      unloaded: this.unloaded,
      settingsChanging: this.denseSettingsChanging,
      sourceRootId: reader?.rootId,
      currentScopeId: () => this.currentNativeScopeId(),
      sourceAuthorityRevision: () => this.searchController.sourceAuthorityRevision(),
      trustedFilesystem: () => {
        const adapter = this.app.vault.adapter;
        return (
          adapter instanceof FileSystemAdapter && !!reader?.matchesRootPath(adapter.getBasePath())
        );
      },
      pathAllowed: (sourceId) => this.nativePathAllowed(sourceId),
    };
    return constructPolicyHostState(input, configuration, runtime);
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
  get standalone(): StandaloneEngine | undefined {
    return this.standaloneHost.standalone;
  }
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
    this.presentation.registerViews(
      {
        type: SEARCH_VIEW,
        factory: (leaf) =>
          new SearchView(
            leaf,
            this.searchController,
            () => this.settings,
            (action) => this.controlSearch(action),
            this.denseUi,
            this.denseMachine,
          ),
      },
      {
        type: CHAT_VIEW,
        factory: (leaf) =>
          new ChatView(
            leaf,
            this.searchController,
            () => this.settings,
            () => this.openChatSettings(),
          ),
      },
      () => this.openSearch(),
    );
    registerCoreCommands(this, {
      openChat: (kind) => this.openChat(kind),
      openFirstSource: () => this.searchController.open(0),
      openBaselinePreview: () => this.openInitialBaselinePreview(),
      controlSearch: (action) => this.controlSearch(action),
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
    registerAdvancedCommands(this, {
      ingest: () => this.ingestAdvancedActiveFile(),
      index: (rebuild) =>
        rebuild ? this.indexAdvancedActiveFile(true) : this.indexAdvancedActiveFile(),
      openSearch: () => this.openAdvancedSearch(),
      cancel: () => this.cancelAdvancedWork(),
      runProbe: () => this.runProbe(),
      cancelProbe: () => this.controller?.cancel(),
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
      const obligations = nativeSourceObligations(paths, {
        navigator,
        engine,
        dense,
        ingestion,
        retrieval,
      });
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
    registerNativeSourceEvents(this, nativeChange);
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
    await this.presentation.openSearch(SEARCH_VIEW);
  }
  /** Explicit editor capture is pinned before opening the chat leaf. */
  async openChat(kind?: 'active-note' | 'editor-selection'): Promise<void> {
    const presentation = this.presentation;
    const fence = presentation.beginChat();
    const revision = this.searchController.sourceAuthorityRevision();
    const current = () =>
      !this.unloaded &&
      !this.denseSettingsChanging &&
      presentation.current(fence) &&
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
    const opened = await presentation.openChat(
      CHAT_VIEW,
      { pinned, current },
      captured,
      (view): view is ChatView => view instanceof ChatView,
      (chat, scope) => chat.applyHostScope(scope),
    );
    if (!opened) throw new StandaloneError('SOURCE_CHANGED');
  }
  private openChatSettings(): void {
    if (this.unloaded) return;
    this.chatSettings?.close();
    const modal = new ChatSettingsModal(
      this.app,
      () => this.settings,
      () => this.unloaded,
      async (pref) => {
        await this.patchSettings((settings) => {
          settings.ai.generation = pref;
        });
      },
    );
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
    return persistQueuedSettings(settingsBarriers, this.settingsStorageKey(), settings, {
      unloaded: () => this.unloaded,
      save: (snapshot) => this.saveData(snapshot),
    });
  }
  private queueSettings(change: (current: SearchSettings) => SearchSettings): Promise<void> {
    return enqueueSettingsTransaction(this.settingsLifecycleQueue, change, {
      settings: () => this.settings,
      unloaded: () => this.unloaded,
      purgeInFlight: () => this.purgeInFlight,
      persist: (settings) => this.persistSettings(settings),
      load: () => this.loadData(),
      publish: (settings) => {
        this.settings = settings;
      },
      publishCommitted: (settings) => {
        this.settings = settings;
        this.standaloneError = null;
      },
      fencePreparation: (settings) => {
        this.denseSettingsChanging = true;
        this.settingsTab?.invalidateEffectivePreview();
        this.retireLifecycleOwner();
        if (this.settings.effectivePolicy || settings.effectivePolicy) this.markingTracker.clear();
      },
      retireRuntime: (settings) => {
        // Revoke graph leases before any persistence or synchronous observers.
        this.standalone?.configureGraph(null);
        const retiringHost = this.denseHost;
        this.searchController.beginRuntimeSettingsChange(
          retiringHost,
          !settings.enabled ||
            JSON.stringify(this.settings.ai.reranking) !== JSON.stringify(settings.ai.reranking),
        );
      },
      finishFence: (pending) => {
        this.denseSettingsChanging = pending;
        if (!this.denseSettingsChanging) this.searchController.endRuntimeSettingsChange();
      },
      controller: this.searchController,
      layoutReady: () => this.layoutReady,
      denseHostPresent: () => !!this.denseHost,
      standalone: () => this.standalone,
      stopDense: () => this.stopDenseHost(),
      attachDense: () => this.attachDenseHost(),
      stopIngestion: () => this.stopIngestion(),
      stopAdvanced: () => this.stopAdvanced(),
      initializeAdvanced: () => this.initializeAdvanced(),
      invalidateStandalone: () => {
        this.standaloneHost.invalidate();
      },
      stopStandalone: () => this.stopStandalone(),
      initializing: () => this.initializing,
      initializeStandalone: () => this.initializeStandalone(),
    });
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
  private legacySourceRouteAdmitted(): boolean {
    return legacySourceRouteAdmitted();
  }
  /** Snapshot the existing revision; no legacy route can admit itself. */
  private captureLegacySourceCurrent(): () => boolean {
    const revision = this.searchController.sourceAuthorityRevision();
    return () =>
      !this.denseSettingsChanging && this.searchController.sourceAuthorityCurrent(revision);
  }
  private legacyAdvancedPort(): LegacyAdvancedPort {
    return {
      app: () => this.app,
      isAdapter: (value): value is FileSystemAdapter => value instanceof FileSystemAdapter,
      isFile: (value): value is TFile => value instanceof TFile,
      isMarkdownView: (value): value is MarkdownView => value instanceof MarkdownView,
      layoutReady: () => this.layoutReady,
      settings: () => this.settings,
      pluginId: () => this.manifest.id,
      captureSourceCurrent: () => this.captureLegacySourceCurrent(),
      storageBarriers: ingestionBarriers,
      ingestion: this.advancedIngestion,
      retrieval: this.advancedRetrieval,
      verified: (path) => this.verifiedAdvancedResult(path),
      ingest: (path) => this.ingestAdvancedPath(path),
    };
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
  ingestAdvancedPath(path: string): Promise<IngestResponse> {
    return ingestLegacyAdvanced(path, () => this.legacyAdvancedPort());
  }
  /** Re-reads source bytes before returning any Advanced evidence to a caller. */
  verifiedAdvancedResult(path: string): Promise<IngestResponse | null> {
    return verifiedLegacyAdvanced(path, () => this.legacyAdvancedPort());
  }
  async indexAdvancedActiveFile(rebuild = false): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) throw new ModelError('SOURCE_REJECTED');
    await this.indexAdvancedPath(file.path, rebuild);
    new Notice('OKS Advanced: real BGE-M3 index committed for ' + file.name);
  }
  indexAdvancedPath(path: string, rebuild = false): Promise<void> {
    return indexLegacyAdvanced(path, rebuild, () => this.legacyAdvancedPort());
  }
  searchAdvanced(request: RetrievalRequest): Promise<RetrievalResponse> {
    return searchLegacyAdvanced(request, () => this.legacyAdvancedPort());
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
  openAdvancedHit(hit: AdvancedEvidenceHit): Promise<void> {
    return openLegacyAdvancedHit(hit, () => this.legacyAdvancedPort());
  }
  async cancelAdvancedWork(): Promise<void> {
    await this.advancedRetrieval.stop();
  }
  private stopIngestion(): Promise<void> {
    return stopAdvancedIngestion(this.advancedIngestion, this.advancedRetrieval, (work) =>
      this.trackStorageDrain(work),
    );
  }
  private trackStorageDrain(stopping: Promise<void>, rootPath?: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (rootPath === undefined && !(adapter instanceof FileSystemAdapter)) return stopping;
    const key = rootPath ?? resolve((adapter as FileSystemAdapter).getBasePath());
    return trackReloadDrain(ingestionBarriers, key, stopping);
  }
  private stopAdvanced(): Promise<void> {
    return this.advancedLifecycle.stop();
  }
  private initializeAdvanced(): Promise<void> {
    return this.advancedLifecycle.initialize();
  }
  checkAdvancedHealth(): Promise<void> {
    return this.advancedLifecycle.check();
  }
  private initializeStandalone(): Promise<void> {
    return this.standaloneHost.initialize(
      (revision) => this.startStandalone(revision),
      () => !this.unloaded && this.settings.enabled,
    );
  }
  /** Native retirement is irreversible. Reserve the existing handoff before
   * calling any host or controller observer; restart on the existing settings
   * queue only after the exact startup and physical shutdown have settled. */
  private retireNativeExclusions(
    lease: NativeExclusionLease,
    reason: NativeExclusionRetirement,
  ): void {
    if (this.nativeExclusions !== lease || this.unloaded) return;
    const retiredRevision = this.standaloneHost.invalidate();
    const startup = this.initializing;
    const closing = this.stopStandalone(true);
    const settled = Promise.all([startup, closing]);
    void settled.catch(() => {});
    this.settingsLifecycleQueue.enqueue(
      async () => {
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
      },
      () => {
        if (!this.unloaded && this.lifecycleRevision === retiredRevision && !this.standalone) {
          this.standaloneError = 'INTERNAL_FAILURE';
          this.searchController.configure(
            this.settings.enabled,
            this.settings.paused,
            this.standaloneError,
          );
        }
      },
    );
  }
  /** One captured native matcher, including live host/adapter identity. */
  private captureNativeExclusions(
    adapter: FileSystemAdapter,
    root: string,
  ): NativeExclusionLease & { readonly rootPath: string } {
    return captureNativeHostLease(
      () => this.app,
      adapter,
      root,
      () => ({
        version: apiVersion,
        desktop: Platform.isDesktopApp,
        linux: process.platform === 'linux',
      }),
      (lease, reason) => this.retireNativeExclusions(lease, reason),
    );
  }
  private currentNativeScopeId(): string | undefined {
    return this.standaloneHost.matchingScopeId(
      (lease) => lease.scope.current(),
      (reader) => reader.rootId,
    );
  }
  private nativePathAllowed(path: string): boolean {
    const lease = this.nativeExclusions;
    return !!lease && lease.scope.allows(path) && this.nativeExclusions === lease;
  }
  private startStandalone(revision: number): Promise<void> {
    return startNativeStandalone(revision, {
      owner: this.standaloneHost,
      app: () => this.app,
      unloaded: () => this.unloaded,
      settings: () => this.settings,
      pluginId: () => this.manifest.id,
      rootBarriers: barriers,
      pathBarriers,
      captureExclusions: (adapter, root) => this.captureNativeExclusions(adapter, root),
      rememberRoot: (rootId) => {
        this.rootId = rootId;
      },
      controller: this.searchController,
      attachDense: () => this.attachDenseHost(),
      finishStart: (engine) => this.finishStandaloneStart(engine),
      stop: (nativeRetirement, fromStartup) => this.stopStandalone(nativeRetirement, fromStartup),
      publishFailure: (code) => {
        this.standaloneError = code;
      },
    });
  }
  private finishStandaloneStart(engine: StandaloneEngine): void {
    this.standaloneError = null;
    if (this.settings.paused) engine.cancel();
    if (!this.denseSettingsChanging) engine.configureGraph(configuredGraph(this.settings.graph));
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
  private stopStandalone(nativeRetirement = false, fromStartup = false): Promise<void> {
    return stopNativeStandalone(nativeRetirement, fromStartup, {
      owner: this.standaloneHost,
      rootBarriers: barriers,
      pathBarriers,
      controller: this.searchController,
      reserveLifecycle: () => this.reserveLifecycleClose(),
      reserveDense: (rootPath) => this.reserveDenseClose(rootPath),
      invalidatePreview: () => this.settingsTab?.invalidateEffectivePreview(),
    });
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
    this.presentation.close();
    this.standaloneHost.invalidate();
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
