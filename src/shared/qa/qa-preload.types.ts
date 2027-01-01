import type { QaTestPlanV1 } from './qa-plan.schema';
import type {
  QaAiAnalysis,
  QaBoundWorkspace,
  QaEventPayload,
  QaHostStatusSnapshot,
  QaMode,
  QaModelSettingsSnapshot,
  QaResult,
  QaRunRecord,
  QaRunSummary,
  QaScenarioRecord
} from './qa.types';
import type { PreloadUnsubscribe } from '../types/preload/system-dialog.types';

export interface QaGeneratePlanRequest {
  taskId: string;
  description: string;
  mode: QaMode;
  modelSettings?: QaModelSettingsSnapshot;
}

export interface QaStartRunRequest {
  taskId: string;
  description: string;
  mode: QaMode;
  plan?: QaTestPlanV1;
  modelSettings?: QaModelSettingsSnapshot;
}

export interface PreloadQaApi {
  qaBindWorkspace: () => Promise<QaResult<QaBoundWorkspace>>;
  qaGetHostStatus: () => Promise<QaResult<QaHostStatusSnapshot>>;
  qaStartHost: () => Promise<QaResult<QaHostStatusSnapshot>>;
  qaStopHost: () => Promise<QaResult<{ stopped: boolean }>>;
  qaGeneratePlan: (req: QaGeneratePlanRequest) => Promise<QaResult<QaTestPlanV1>>;
  qaStartRun: (req: QaStartRunRequest) => Promise<QaResult<QaRunRecord>>;
  qaCancelRun: (runId: string) => Promise<QaResult<{ canceled: boolean }>>;
  qaGetRun: (runId: string) => Promise<QaResult<QaRunRecord>>;
  qaListRuns: () => Promise<QaResult<QaRunSummary[]>>;
  qaListScenarios: () => Promise<QaResult<QaScenarioRecord[]>>;
  qaPromoteScenario: (scenarioId: string) => Promise<QaResult<QaScenarioRecord>>;
  qaAnalyzeRun: (runId: string, modelSettings?: QaModelSettingsSnapshot) => Promise<QaResult<QaAiAnalysis>>;
  qaSubscribeToEvents: (callback: (payload: QaEventPayload) => void) => PreloadUnsubscribe;
}
