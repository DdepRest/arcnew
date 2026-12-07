import type { LongTermMemoryEntry, MemoryCategory } from '../memory';
import type {
  Artifact,
  CoherenceRecord,
  Decision,
  DecisionStatusType,
  MetricSource,
  Objective,
  ObjectiveOwner,
  Outcome,
  PredictionNode
} from '../objective';
import type { ToolDefinition, ToolResult } from '../tools';
import type { PreloadUnsubscribe } from './system-dialog.types';

export interface AiChunkEventPayload {
  chunk: string;
  done: boolean;
  reqId: string;
}

export interface AiProviderConfig {
  id: string;
  name: string;
  type: 'local' | 'cloud';
  endpoint: string;
  apiKey?: string;
  baseUrl?: string;
  model: string;
  selectedModels?: string[];
  routingStrategy?: 'smart_route' | 'fallback' | 'ensemble';
  priority: number;
  maxTokens: number;
  temperature: number;
  enabled: boolean;
  isExclusive?: boolean;
  modelsUpdatedAt?: number;
  modelsFetchError?: string;
  lastModelsFetchAt?: number;
  noAuthHeader?: boolean;
}

export interface SkillRecord {
  id: string;
  title: string;
  desc: string;
  icon: string;
  enabled: boolean;
  triggers: string[];
  isBuiltIn?: boolean;
  [key: string]: unknown;
}

export type MacroSummaryRecord = Record<string, unknown>;

export interface PreloadAiApi {
  aiRequest: (
    text: string,
    context: unknown[],
    reqId: string,
    settings?: Record<string, unknown>
  ) => Promise<string | { success: boolean; error?: string }>;
  abortAiRequest: () => Promise<{ success: boolean }>;
  aiPrefillPartial: (payload: {
    partialText: string;
    context?: unknown[];
    settings?: Record<string, unknown>;
    utteranceId?: string;
  }) => Promise<unknown>;
  aiCancelPrefill: (reason?: string) => Promise<{ success: boolean }>;
  getAiPrefillStats: () => Promise<Record<string, unknown>>;
  getLlmCacheStats: () => Promise<{
    count: number;
    sizeBytes: number;
    oldestCreatedAt: number | null;
  }>;
  clearLlmCache: () => Promise<{ deleted?: number } | void>;
  onAiChunk: (callback: (data: AiChunkEventPayload) => void) => PreloadUnsubscribe;
  onAiRouteInfo: (
    callback: (data: {
      reqId: string;
      modelName: string;
      target: 'local' | 'cloud';
      cause: string;
      [key: string]: unknown;
    }) => void
  ) => PreloadUnsubscribe;
  onAiTextCorrected: (
    callback: (data: { originalText: string; correctedText: string }) => void
  ) => PreloadUnsubscribe;
  getAiProviders: () => Promise<AiProviderConfig[]>;
  getQuarantinedAiProviders: () => Promise<
    Array<{ id: string; name: string; quarantineUntil: number }>
  >;
  resetAiProviderHealth: (id: string) => Promise<{ success: boolean }>;
  saveAiProvider: (
    provider: AiProviderConfig
  ) => Promise<{ success: boolean; storageMode?: string; error?: string }>;
  deleteAiProvider: (id: string) => Promise<{ success: boolean; error?: string }>;
  testAiConnection: (provider: AiProviderConfig) => Promise<{ success: boolean; error?: string }>;
  getAvailableModels: (provider: AiProviderConfig) => Promise<{ models: string[] }>;
  scanFreeLlm: (host?: string) => Promise<{
    found: boolean;
    host?: string;
    port?: number;
    baseUrl?: string;
    endpoint?: string;
    models?: string[];
    latencyMs?: number;
    error?: string;
  }>;
  checkBuiltinModel: (modelName?: string) => Promise<boolean>;
  downloadBuiltinModel: (
    modelName?: string,
    force?: boolean
  ) => Promise<{ success: boolean; error?: string }>;
  cancelBuiltinModelDownload: () => Promise<{ success: boolean }>;
  initializeBuiltinModel: (
    modelName?: string,
    settings?: Record<string, unknown>
  ) => Promise<boolean>;
  forceUnloadAiModel: () => Promise<{ success: boolean }>;
  testBuiltinModel: (
    modelName?: string,
    promptText?: string,
    maxTokens?: number
  ) => Promise<string>;
  checkOllamaOnline: () => Promise<{ online: boolean }>;
  logDialog: (
    userText: string,
    arcResponse: string,
    details?: Record<string, unknown>
  ) => Promise<{ success: boolean; error?: string }>;
  analyzeScreenVision: () => Promise<
    string | { success: boolean; text?: string; error?: string }
  >;
  analyzeVision: (payload?: {
    imageBase64?: string;
    mimeType?: string;
    prompt?: string;
  }) => Promise<string | { success: boolean; text?: string; model?: string; error?: string }>;
  classifyCommand: (text: string, settings?: Record<string, unknown>) => Promise<string | null>;
  onModelDownloadProgress: (
    callback: (data: {
      bytes_done: number;
      total_bytes: number;
      filename: string;
      error?: string;
    }) => void
  ) => PreloadUnsubscribe;
  onLlmFallbackRequired: (
    callback: (data: {
      modelName: string;
      sizeBytes: number;
      reason: string;
      timeoutMs: number;
    }) => void
  ) => PreloadUnsubscribe;
  approveLlmFallback: () => Promise<{ success: boolean; message?: string }>;
  rejectLlmFallback: () => Promise<{ success: boolean; message?: string }>;
  getActiveModelDownload: () => Promise<{
    modelName: string;
    loadedBytes: number;
    totalBytes: number;
  } | null>;
  cancelBuiltinDownload: () => Promise<{ success: boolean }>;
  resetHfCooldown: () => Promise<{ success: boolean }>;
  onHfCooldownTick: (
    callback: (data: { remainingSeconds: number }) => void
  ) => PreloadUnsubscribe;
  onAiModelLoading: (
    callback: (data: { modelName: string; status: 'loading' | 'ready' | 'error' }) => void
  ) => PreloadUnsubscribe;
  getMultimodalModel: () => Promise<{ model: string; hasKey: boolean }>;
}

export interface PreloadMemorySkillsApi {
  memoryGetAll: () => Promise<LongTermMemoryEntry[]>;
  memorySearch: (
    query: string,
    category?: MemoryCategory | 'all' | string
  ) => Promise<LongTermMemoryEntry[]>;
  memoryGetByKey: (key: string) => Promise<LongTermMemoryEntry | null>;
  memoryDelete: (id: string) => Promise<{ success: boolean }>;
  memoryUpdate: (
    id: string,
    updates: Partial<LongTermMemoryEntry> & Record<string, unknown>
  ) => Promise<{ success: boolean; error?: string }>;
  memoryCreate: (
    entry: Partial<LongTermMemoryEntry> & Record<string, unknown>
  ) => Promise<{ success: boolean; entry?: LongTermMemoryEntry }>;
  memoryImport: (
    items: Array<Partial<LongTermMemoryEntry> & Record<string, unknown>>
  ) => Promise<{ success: boolean; importedCount?: number; error?: string }>;
  memoryClearAll: () => Promise<{ success: boolean }>;
  memoryGetStats: () => Promise<{
    totalEntries: number;
    vectorCount: number;
    categories: Record<string, number>;
    recentBehaviorCount: number;
  }>;
  toolsList: () => Promise<ToolDefinition[]>;
  toolsExecute: (name: string, params: Record<string, unknown>) => Promise<ToolResult>;
  skillsList: () => Promise<SkillRecord[]>;
  skillsToggle: (id: string) => Promise<boolean>;
  skillsUpdateTriggers: (id: string, triggers: string[]) => Promise<boolean>;
  skillsAddTrigger: (id: string, phrase: string) => Promise<boolean>;
  skillsRemoveTrigger: (id: string, phrase: string) => Promise<boolean>;
  skillsReset: (id: string) => Promise<boolean>;
  skillsClone: (id: string) => Promise<boolean>;
  skillsCreate: () => Promise<string>;
  launcherGetFolders: () => Promise<string[]>;
  launcherAddFolder: () => Promise<string | null>;
  launcherRemoveFolder: (path: string) => Promise<boolean>;
  launcherRefreshIndex: () => Promise<{
    success: boolean;
    indexed?: number;
    folders?: number;
    elapsedMs?: number;
    note?: 'no_folders';
    error?: string;
  }>;
  launcherSearch: (payload: { query: string; limit?: number }) => Promise<{
    results: Array<{
      name: string;
      path: string;
      type: 'exe' | 'lnk' | 'bat' | 'cmd';
      folder: string;
    }>;
  }>;
  launcherLaunch: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
  macrosList: () => Promise<MacroSummaryRecord[]>;
  macrosSave: (
    id: string,
    data: Record<string, unknown>
  ) => Promise<boolean | { success: boolean; error?: string }>;
  macrosLoad: (
    id: string
  ) => Promise<({ name?: string; description?: string } & Record<string, unknown>) | null>;
  macrosDelete: (id: string) => Promise<boolean | { success: boolean; error?: string }>;
  macrosExecute: (id: string) => Promise<boolean | { success: boolean; error?: string }>;
  onApprovalRequest: (
    callback: (data: {
      id: string;
      actionType: string;
      target: string;
      reason?: string;
      metadata?: Record<string, unknown>;
    }) => void
  ) => PreloadUnsubscribe;
  respondApproval: (
    idOrPayload: string | { id: string; approved: boolean },
    maybeApproved?: boolean
  ) => Promise<{ success: boolean; error?: string }>;
}

export interface PreloadObjectivesApi {
  objectiveGetAll: () => Promise<Objective[]>;
  objectiveGetEntropyState: () => Promise<{
    entropy: number;
    state: string;
    autoApprove: boolean;
  }>;
  objectiveSetAutoApprove: (data: { autoApprove: boolean }) => Promise<boolean>;
  objectiveCreate: (data: {
    title: string;
    description: string;
    owner: ObjectiveOwner | string;
    priority: number;
    deadline?: string;
  }) => Promise<Objective>;
  objectiveAddOutcome: (data: {
    objectiveId: string;
    title: string;
    metricName: string;
    metricSource: MetricSource | string;
    baseline: number;
    target: number;
  }) => Promise<Outcome>;
  objectiveGetGraph: () => Promise<{
    nodes: Array<Record<string, unknown>>;
    links: Array<Record<string, unknown>>;
  }>;
  objectiveDecompose: (data: {
    objectiveId: string;
    taskDescriptionText: string;
  }) => Promise<{ success: boolean; draft: unknown }>;
  objectiveDecomposeDraft: (data: {
    objectiveId: string;
    taskDescriptionText?: string;
  }) => Promise<unknown>;
  objectiveGetPendingDraft: (data: {
    objectiveId: string;
  }) => Promise<{ success: boolean; draft: unknown | null }>;
  objectiveApproveDraft: (data: {
    objectiveId: string;
    draft?: unknown;
  }) => Promise<{
    success: boolean;
    committed?: { outcomes?: number; tasks?: number };
    [key: string]: unknown;
  }>;
  objectiveUpdateOutcomeValue: (data: {
    outcomeId: string;
    currentValue: number;
  }) => Promise<boolean>;
  objectiveAddDependency: (data: {
    parentId: string;
    childId: string;
    weight: number;
  }) => Promise<boolean>;
  objectiveEvaluateHealth: (
    objectiveId: string
  ) => Promise<{ confidence: number; is_off_trajectory: boolean }>;
  objectiveGenerateRouteMap: (objectiveId: string) => Promise<unknown>;
  objectiveApproveRoute: (data: { objectiveId: string; changes?: unknown }) => Promise<unknown>;
  objectiveModifyRoute: (data: { objectiveId: string; changes: unknown }) => Promise<unknown>;
  objectiveDeclineRoute: (data: { objectiveId: string }) => Promise<unknown>;
  objectiveRollback: (data: {
    objectiveId: string;
  }) => Promise<{
    success: boolean;
    rolledBackActions: number;
    skippedActions: number;
    errors: string[];
  }>;
  objectiveSaveLayout: (data: { objectiveId: string; layout: unknown }) => Promise<boolean>;
  onRollbackProgress: (
    callback: (val: { current: number; total: number; message: string }) => void
  ) => PreloadUnsubscribe;
  decisionGetAll: () => Promise<Decision[]>;
  decisionCreate: (data: {
    objectiveId: string | null;
    title: string;
    rationale: string;
  }) => Promise<Decision>;
  decisionUpdateStatus: (data: {
    id: string;
    status: DecisionStatusType | string;
  }) => Promise<boolean>;
  decisionGetArtifacts: () => Promise<Artifact[]>;
  decisionGetPredictionNodes: () => Promise<PredictionNode[]>;
  decisionGetCoherenceHistory: (limit?: number) => Promise<CoherenceRecord[]>;
}
