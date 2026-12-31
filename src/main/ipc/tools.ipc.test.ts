import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (event: any, payload?: any) => Promise<any>>();
const mockIsTrustedSender = vi.fn();
const mockGetToolDefinitions = vi.fn();
const mockExecuteTool = vi.fn();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: any, payload?: any) => Promise<any>) => {
      handlers.set(channel, handler);
    })
  }
}));

vi.mock('../services/approval.service', () => ({
  approvalService: {
    isTrustedSender: (...args: any[]) => mockIsTrustedSender(...args)
  }
}));

vi.mock('../services/tools/tool-dispatcher', () => ({
  ToolDispatcher: {
    getInstance: () => ({
      getToolDefinitions: (...args: any[]) => mockGetToolDefinitions(...args),
      executeTool: (...args: any[]) => mockExecuteTool(...args)
    })
  }
}));

import { registerToolsIpc } from './tools.ipc';

describe('tools.ipc', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerToolsIpc();
  });

  it('rejects untrusted senders on tools:list before reading tool definitions', async () => {
    mockIsTrustedSender.mockReturnValue({ trusted: false, reason: 'UNTRUSTED_ORIGIN' });
    const res = await handlers.get('tools:list')!({ sender: { id: 1 } });
    expect(res).toEqual({ success: false, error: 'UNTRUSTED_ORIGIN' });
    expect(mockGetToolDefinitions).not.toHaveBeenCalled();
  });

  it('returns ToolDefinition[] unchanged for trusted tools:list callers', async () => {
    const defs = [{ name: 'system_control', description: 'd', parameters: { type: 'object', properties: {}, required: ['action'] } }];
    mockIsTrustedSender.mockReturnValue({ trusted: true });
    mockGetToolDefinitions.mockReturnValue(defs);
    const res = await handlers.get('tools:list')!({ sender: { id: 1 } });
    expect(res).toBe(defs);
  });

  it('rejects untrusted senders on tools:execute before invoking ToolDispatcher', async () => {
    mockIsTrustedSender.mockReturnValue({ trusted: false, reason: 'UNTRUSTED_SENDER_WEBCONTENTS' });
    const res = await handlers.get('tools:execute')!({ sender: { id: 2 } }, { name: 'system_control', params: { action: 'get_system_info' } });
    expect(res).toEqual({ success: false, error: 'UNTRUSTED_SENDER_WEBCONTENTS' });
    expect(mockExecuteTool).not.toHaveBeenCalled();
  });

  it.each([null, undefined, 'bad', [], {}, { name: '' }, { name: 'system_control', params: 'nope' }, { name: 'system_control', params: [] }, { name: 'system_control', params: null }])(
    'rejects malformed tools:execute payload %j with INVALID_PAYLOAD',
    async (payload) => {
      mockIsTrustedSender.mockReturnValue({ trusted: true });
      const res = await handlers.get('tools:execute')!({ sender: { id: 1 } }, payload);
      expect(res).toEqual({ success: false, error: 'INVALID_PAYLOAD' });
      expect(mockExecuteTool).not.toHaveBeenCalled();
    }
  );

  it('forwards valid trusted tools:execute payloads including omitted params', async () => {
    mockIsTrustedSender.mockReturnValue({ trusted: true });
    mockExecuteTool.mockResolvedValue({ success: true, data: 'ok', toolName: 'system_control' });
    const res = await handlers.get('tools:execute')!({ sender: { id: 1 } }, { name: 'system_control' });
    expect(res).toEqual({ success: true, data: 'ok', toolName: 'system_control' });
    expect(mockExecuteTool).toHaveBeenCalledWith('system_control', undefined);
  });
});
