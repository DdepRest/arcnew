# ARC-080 — Voice Calibration IPC Contract & Renderer Microphone Test Audit

- **Status:** Read-Only Architectural Audit & Follow-up Specification (Phase 3 / Workstream F of `ARC-078`)
- **Date:** 2026-12-08
- **Parent Task:** `ARC-078`
- **Scope Notice:** Per `ARC-078` Phase 3 rules, Workstream F is strictly a read-only audit during `ARC-078`. No runtime files (`src/main/ipc/voice.ipc.ts`, `src/main/preload/preload-voice-stt.ts`, `src/renderer/features/settings/composables/useMicTest.ts`, or protected `src/renderer/composables/useVoice.ts`) were modified.

---

## 1. Audited Runtime Files (Read-Only Inspection)

| File | Lines Inspected | Actual Runtime Behavior |
|---|---|---|
| `src/main/ipc/voice.ipc.ts` | Lines `335–371` | Registers `ipcMain.handle('voice:calibration-start', ...)` and `ipcMain.handle('voice:calibration-stop', ...)`. Returns a static stub payload on stop: `{ success: true, status: 'calibrated', recommendedVadThreshold: 0.015, noiseFloorRms: 0.004, peakRms: 0.042, timestamp }`. Does not capture or analyze audio frames in the main process. |
| `src/main/preload/preload-voice-stt.ts` | Lines `53–55` | Exposes `startCalibration: () => ipcRenderer.invoke('voice:calibration-start')` and `stopCalibration: () => ipcRenderer.invoke('voice:calibration-stop')` on the preload voice bridge. |
| `src/renderer/features/settings/composables/useMicTest.ts` | Lines `1–228` | Implements a real 3-second local microphone check using Web Audio API (`AudioContext`, `AnalyserNode`) for live UI level metering and `MediaRecorder` (`audio/webm;codecs=opus` / `audio/webm`) to record a 3-second audio clip and play it back locally via `new Audio(url)`. Never invokes `voice:calibration-start` or `voice:calibration-stop`. |

---

## 2. Architectural Mismatch Identified

1. **Unused Main-Process Calibration IPC Stub:** `voice:calibration-start` and `voice:calibration-stop` in `src/main/ipc/voice.ipc.ts:337-368` return hardcoded numbers (`recommendedVadThreshold: 0.015`, `noiseFloorRms: 0.004`, `peakRms: 0.042`) that do not reflect actual microphone hardware noise floor or gain.
2. **Disconnected Renderer Metering:** `useMicTest.ts` already computes real-time time-domain/frequency-domain audio levels from the selected input device via `AnalyserNode` during its 3-second `MediaRecorder` test, but discards the measured RMS distribution instead of computing an adaptive VAD threshold or persisting calibration telemetry.

---

## 3. Target Remediation Specification for `ARC-080`

When `ARC-080` is scheduled for implementation:
1. **Renderer RMS Sampling (`useMicTest.ts`):**
   - During the 3-second capture window, sample time-domain float frames (`analyser.getFloatTimeDomainData`) at 60 Hz to compute true `noiseFloorRms` (10th percentile RMS), `peakRms` (95th percentile RMS), and signal-to-noise ratio (SNR).
2. **Main IPC Contract Alignment (`voice.ipc.ts` & `preload-voice-stt.ts`):**
   - Update `voice:calibration-stop` to accept measured `{ deviceId, noiseFloorRms, peakRms, sampleCount, durationMs }` from the renderer (validated with strict numeric bounds), compute a clamped `recommendedVadThreshold = clamp(noiseFloorRms * 2.5, 0.005, 0.15)`, persist the calibrated threshold to voice settings, and return `status: 'calibrated'` only when real sample telemetry is provided (failing closed with `status: 'uncalibrated'` if no samples were captured).
3. **Protected Zone Isolation:**
   - Do not modify `src/renderer/composables/useVoice.ts` or `VoiceFSM` state transitions; pass the calibrated threshold exclusively through the existing voice settings store/configuration contract.
