export * from './system-dialog.types';
export * from './voice-media.types';
export * from './ai-cognitive.types';
export * from '../../qa/qa-preload.types';

import type {
  PreloadDialogApi,
  PreloadSystemApi,
  PreloadTasksFilesApi
} from './system-dialog.types';
import type {
  PreloadMediaVkApi,
  PreloadTranscriptionApi,
  PreloadTtsApi,
  PreloadVoiceSttApi
} from './voice-media.types';
import type {
  PreloadAiApi,
  PreloadMemorySkillsApi,
  PreloadObjectivesApi
} from './ai-cognitive.types';
import type { PreloadQaApi } from '../../qa/qa-preload.types';

export interface ArcPreloadApi
  extends PreloadDialogApi,
    PreloadTtsApi,
    PreloadSystemApi,
    PreloadVoiceSttApi,
    PreloadAiApi,
    PreloadMemorySkillsApi,
    PreloadObjectivesApi,
    PreloadMediaVkApi,
    PreloadTranscriptionApi,
    PreloadTasksFilesApi,
    PreloadQaApi {}
