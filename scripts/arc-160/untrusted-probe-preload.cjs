const { contextBridge, ipcRenderer } = require('electron');

const QA_INVOKE_CHANNELS = [
  'qa:bind-workspace',
  'qa:get-host-status',
  'qa:start-host',
  'qa:stop-host',
  'qa:generate-plan',
  'qa:start-run',
  'qa:cancel-run',
  'qa:get-run',
  'qa:list-runs',
  'qa:list-scenarios',
  'qa:promote-scenario',
  'qa:analyze-run'
];

const SAMPLE_PAYLOADS = {
  'qa:generate-plan': [{ taskId: 'ARC-160-PROBE', description: 'untrusted probe', mode: 'AUTO_QA' }],
  'qa:start-run': [{ taskId: 'ARC-160-PROBE', description: 'untrusted probe', mode: 'AUTO_QA' }],
  'qa:cancel-run': ['run_probe_untrusted'],
  'qa:get-run': ['run_probe_untrusted'],
  'qa:promote-scenario': ['scn_probe_untrusted'],
  'qa:analyze-run': [{ runId: 'run_probe_untrusted' }]
};

let qaEventCount = 0;
let qaEventListener = null;

contextBridge.exposeInMainWorld('__arc160Probe', {
  invokeAll: async () => {
    const results = {};
    for (const channel of QA_INVOKE_CHANNELS) {
      try {
        const args = SAMPLE_PAYLOADS[channel] || [];
        results[channel] = await ipcRenderer.invoke(channel, ...args);
      } catch (err) {
        results[channel] = {
          ok: false,
          error: err && err.message ? String(err.message) : 'INVOKE_THREW'
        };
      }
    }
    return results;
  },
  subscribeQaEvent: () => {
    if (qaEventListener) {
      ipcRenderer.removeListener('qa:event', qaEventListener);
    }
    qaEventCount = 0;
    qaEventListener = () => {
      qaEventCount += 1;
    };
    ipcRenderer.on('qa:event', qaEventListener);
    return true;
  },
  getQaEventCount: () => qaEventCount,
  unsubscribeQaEvent: () => {
    if (!qaEventListener) return false;
    ipcRenderer.removeListener('qa:event', qaEventListener);
    qaEventListener = null;
    return true;
  }
});
