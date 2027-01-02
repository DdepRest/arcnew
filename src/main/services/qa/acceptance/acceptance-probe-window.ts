import { BrowserWindow } from 'electron';
import * as fs from 'fs';
import { ARC160_QA_INVOKE_CHANNELS } from '../../../../shared/qa/qa-acceptance-control';
import { approvalService } from '../../approval.service';
import { qaCoordinator } from '../qa-coordinator';

export interface IpcSecurityProbeResult {
  trustedControlPassed: boolean;
  trustedControlError?: string;
  untrustedInvokeRejectedCount: number;
  untrustedInvokeTotalCount: number;
  untrustedInvokeResults: Record<string, { rejected: boolean; error?: string }>;
  pushChannelTest: {
    subscribed: boolean;
    eventDelivered: boolean;
    unsubscribed: boolean;
    postUnsubscribeDelivery: boolean;
    broadcastBehaviorNote: string;
  };
}

const BROADCAST_NOTE =
  'qaCoordinator.broadcastEvent() sends qa:event to all BrowserWindow.getAllWindows() without approvalService.isTrustedSender() filtering; push channel is NOT covered by the 12 invoke trust checks.';

function isRejectedResponse(res: unknown): { rejected: boolean; error?: string } {
  if (!res || typeof res !== 'object') {
    return { rejected: false, error: 'NON_OBJECT_RESPONSE' };
  }
  const obj = res as { ok?: unknown; error?: unknown };
  if (obj.ok === false && typeof obj.error === 'string' && obj.error.length > 0) {
    return { rejected: true, error: obj.error };
  }
  return { rejected: false, error: typeof obj.error === 'string' ? obj.error : undefined };
}

export async function runUntrustedIpcProbes(probePreloadPath: string): Promise<IpcSecurityProbeResult> {
  if (!fs.existsSync(probePreloadPath)) {
    throw new Error(`PROBE_PRELOAD_MISSING:${probePreloadPath}`);
  }

  let trustedControlPassed = false;
  let trustedControlError: string | undefined;
  const trustedWin = approvalService.getTrustedWindow();
  if (trustedWin && !trustedWin.isDestroyed()) {
    const trustedCheck = approvalService.isTrustedSender({
      sender: trustedWin.webContents,
      senderFrame: trustedWin.webContents.mainFrame
    });
    if (trustedCheck.trusted) {
      const hostRes = await qaCoordinator.getHostStatus();
      trustedControlPassed = hostRes.ok;
      if (!hostRes.ok) trustedControlError = hostRes.error;
    } else {
      trustedControlError = trustedCheck.reason || 'TRUSTED_WINDOW_NOT_TRUSTED';
    }
  } else {
    trustedControlError = 'NO_TRUSTED_MAIN_WINDOW';
  }

  const probeWin = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      preload: probePreloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  const untrustedInvokeResults: Record<string, { rejected: boolean; error?: string }> = {};
  let untrustedInvokeRejectedCount = 0;
  let pushResult = {
    subscribed: false,
    eventDelivered: false,
    unsubscribed: false,
    postUnsubscribeDelivery: false,
    broadcastBehaviorNote: BROADCAST_NOTE
  };

  try {
    await probeWin.loadURL('data:text/html;charset=utf-8,<!doctype html><html><body>arc-160-probe</body></html>');

    const rawInvokeMap = (await probeWin.webContents.executeJavaScript(
      `window.__arc160Probe.invokeAll()`,
      false
    )) as Record<string, unknown>;

    for (const channel of ARC160_QA_INVOKE_CHANNELS) {
      const entry = rawInvokeMap ? rawInvokeMap[channel] : undefined;
      const evaluated = isRejectedResponse(entry);
      untrustedInvokeResults[channel] = evaluated;
      if (evaluated.rejected) untrustedInvokeRejectedCount++;
    }

    // Separately verify qa:event push channel lifecycle (subscribe -> deliver -> unsubscribe -> no further delivery).
    const subscribed = Boolean(await probeWin.webContents.executeJavaScript(`window.__arc160Probe.subscribeQaEvent()`, false));
    probeWin.webContents.send('qa:event', { kind: 'log', message: 'arc160-probe-1', ts: new Date().toISOString() });
    await new Promise((r) => setTimeout(r, 80));
    const countAfterFirst = Number(await probeWin.webContents.executeJavaScript(`window.__arc160Probe.getQaEventCount()`, false));
    const unsubscribed = Boolean(await probeWin.webContents.executeJavaScript(`window.__arc160Probe.unsubscribeQaEvent()`, false));
    probeWin.webContents.send('qa:event', { kind: 'log', message: 'arc160-probe-2', ts: new Date().toISOString() });
    await new Promise((r) => setTimeout(r, 80));
    const countAfterUnsub = Number(await probeWin.webContents.executeJavaScript(`window.__arc160Probe.getQaEventCount()`, false));

    pushResult = {
      subscribed,
      eventDelivered: countAfterFirst === 1,
      unsubscribed,
      postUnsubscribeDelivery: countAfterUnsub !== countAfterFirst,
      broadcastBehaviorNote: BROADCAST_NOTE
    };
  } finally {
    if (!probeWin.isDestroyed()) {
      probeWin.destroy();
    }
  }

  return {
    trustedControlPassed,
    ...(trustedControlError ? { trustedControlError } : {}),
    untrustedInvokeRejectedCount,
    untrustedInvokeTotalCount: ARC160_QA_INVOKE_CHANNELS.length,
    untrustedInvokeResults,
    pushChannelTest: pushResult
  };
}
