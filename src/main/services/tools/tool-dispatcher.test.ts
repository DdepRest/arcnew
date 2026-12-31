import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolDispatcher } from './tool-dispatcher';

describe('ToolDispatcher logging and error sanitization', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  const combinedLogs = () =>
    [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .map((args) => JSON.stringify(args))
      .join('\n');

  it('does not log raw type_text secrets or arbitrary error messages/stacks', async () => {
    const dispatcher = ToolDispatcher.getInstance();
    dispatcher.registerTool({
      definition: { name: 'test_secret_tool', description: 'test', parameters: { type: 'object', properties: {}, required: [] } },
      execute: vi.fn().mockRejectedValue(new Error('RAW_ERR_SUPER_SECRET_PASSWORD_999'))
    });

    const res = await dispatcher.executeTool('test_secret_tool', { action: 'type_text', text: 'SUPER_SECRET_PASSWORD_999' });
    expect(res).toEqual({ success: false, error: 'TOOL_EXECUTION_FAILED', toolName: 'test_secret_tool' });
    const logs = combinedLogs();
    expect(logs).not.toContain('SUPER_SECRET_PASSWORD_999');
    expect(logs).not.toContain('RAW_ERR_SUPER_SECRET_PASSWORD_999');
    expect(logs).toContain('textLength');
  });

  it('sanitizes unknown tool names, arbitrary actions/keys, Wikipedia empty fallback, and Wikipedia/web_search errors', async () => {
    const dispatcher = ToolDispatcher.getInstance();
    const unknownRes = await dispatcher.executeTool('evil\nmissing_tool_SECRET', {
      action: 'evil_action_SECRET',
      my_secret_key_999: 'SECRET_PARAM_123'
    });
    expect(unknownRes).toEqual({ success: false, error: 'TOOL_NOT_FOUND', toolName: 'unknown_tool' });
    const unknownLogs = combinedLogs();
    expect(unknownLogs).not.toContain('missing_tool_SECRET');
    expect(unknownLogs).not.toContain('evil_action_SECRET');
    expect(unknownLogs).not.toContain('my_secret_key_999');
    expect(unknownLogs).not.toContain('SECRET_PARAM_123');
    expect(unknownLogs).toContain('unknown_tool');
    expect(unknownLogs).toContain('unknown_action');
    expect(unknownLogs).toContain('unknownParamKeyCount');

    const origWiki = (dispatcher as any).tools.get('wikipedia');
    const origWeb = (dispatcher as any).tools.get('web_search');
    try {
      dispatcher.registerTool({
        definition: { name: 'wikipedia', description: 'wiki', parameters: { type: 'object', properties: {}, required: [] } },
        execute: vi.fn().mockResolvedValue({ success: true, data: [], toolName: 'wikipedia' })
      });
      dispatcher.registerTool({
        definition: { name: 'web_search', description: 'web', parameters: { type: 'object', properties: {}, required: [] } },
        execute: vi.fn().mockResolvedValue({ success: true, data: { results: [] }, toolName: 'web_search' })
      });

      await dispatcher.executeTool('wikipedia', { query: 'PRIVATE_WIKI_QUERY_777' });
      expect(combinedLogs()).not.toContain('PRIVATE_WIKI_QUERY_777');

      dispatcher.registerTool({
        definition: { name: 'wikipedia', description: 'wiki', parameters: { type: 'object', properties: {}, required: [] } },
        execute: vi.fn().mockRejectedValue(new Error('WIKI_STACK_SECRET_888'))
      });
      dispatcher.registerTool({
        definition: { name: 'web_search', description: 'web', parameters: { type: 'object', properties: {}, required: [] } },
        execute: vi.fn().mockRejectedValue(new Error('WEB_STACK_SECRET_999'))
      });

      const fbRes = await dispatcher.executeTool('wikipedia', { query: 'PRIVATE_WIKI_QUERY_888' });
      expect(fbRes).toEqual({ success: false, error: 'TOOL_EXECUTION_FAILED', toolName: 'web_search' });
      const logs = combinedLogs();
      expect(logs).not.toContain('PRIVATE_WIKI_QUERY_888');
      expect(logs).not.toContain('WIKI_STACK_SECRET_888');
      expect(logs).not.toContain('WEB_STACK_SECRET_999');
    } finally {
      if (origWiki) dispatcher.registerTool(origWiki);
      if (origWeb) dispatcher.registerTool(origWeb);
    }
  });
});
