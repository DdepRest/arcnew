import { contextBridge, ipcRenderer } from 'electron';
import type { ArcPreloadApi } from '../shared/types/preload';
import { createAiPreloadApi } from './preload-ai';
import { createDialogPreloadApi } from './preload-dialog';
import { createMediaVkPreloadApi } from './preload-media-vk';
import { createMemorySkillsPreloadApi } from './preload-memory-skills';
import { createObjectivesPreloadApi } from './preload-objectives';
import { createSystemPreloadApi } from './preload-system';
import { createTasksFilesPreloadApi } from './preload-tasks-files';
import { createTranscriptionPreloadApi } from './preload-transcription';
import { createTtsPreloadApi } from './preload-tts';
import { plain } from './preload-utils';
import { createVoiceSttPreloadApi } from './preload-voice-stt';
import { createQaPreloadApi } from './preload-qa';

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
const api: ArcPreloadApi = {
  ...createTtsPreloadApi(ipcRenderer),
  ...createDialogPreloadApi(ipcRenderer, plain),
  ...createSystemPreloadApi(ipcRenderer, plain),
  ...createVoiceSttPreloadApi(ipcRenderer, plain),
  ...createAiPreloadApi(ipcRenderer, plain),
  ...createMemorySkillsPreloadApi(ipcRenderer, plain),
  ...createObjectivesPreloadApi(ipcRenderer),
  ...createMediaVkPreloadApi(ipcRenderer),
  ...createTranscriptionPreloadApi(ipcRenderer),
  ...createTasksFilesPreloadApi(ipcRenderer),
  ...createQaPreloadApi(ipcRenderer, plain)
};

contextBridge.exposeInMainWorld('api', api);
