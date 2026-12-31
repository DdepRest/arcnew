import { ipcMain } from 'electron';
import { approvalService } from '../services/approval.service';
import { ToolDispatcher } from '../services/tools/tool-dispatcher';
import { isPlainObject } from '../services/tools/system-control.input';

export function setupMemoryIpc() {
  // Existing memory IPCs would be here if I haven't moved them yet.
}

export function registerToolsIpc() {
  const dispatcher = ToolDispatcher.getInstance();

  ipcMain.handle('tools:list', async (event) => {
    const trust = approvalService.isTrustedSender(event);
    if (!trust.trusted) {
      return { success: false, error: trust.reason || 'UNTRUSTED_SENDER' };
    }
    return dispatcher.getToolDefinitions();
  });

  ipcMain.handle('tools:execute', async (event, payload: unknown) => {
    const trust = approvalService.isTrustedSender(event);
    if (!trust.trusted) {
      return { success: false, error: trust.reason || 'UNTRUSTED_SENDER' };
    }

    if (!isPlainObject(payload)) {
      return { success: false, error: 'INVALID_PAYLOAD' };
    }

    const { name, params } = payload;
    if (typeof name !== 'string' || !name.trim()) {
      return { success: false, error: 'INVALID_PAYLOAD' };
    }
    if (params !== undefined && !isPlainObject(params)) {
      return { success: false, error: 'INVALID_PAYLOAD' };
    }

    return await dispatcher.executeTool(name.trim(), params);
  });
}
