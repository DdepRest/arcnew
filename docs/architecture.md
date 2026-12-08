# Архитектура и Структура (A.R.C. Core)

## 1. Паттерны и Слои
- **Главный процесс (Main)**:
  - `src/main/services/`: Изолированные классы-сервисы, отвечающие за одну бизнес-область.
  - `src/main/ipc/`: Обработчики IPC (Inter-Process Communication), регистрирующие мосты между UI и системными сервисами.
  - Паттерн *Провайдер* (LLM): Интерфейс `AiProvider` и `ProviderManager` управляют LLM-запросами, разделяя логику вендоров.
- **Интерфейс (Renderer)**:
  - `src/renderer/features/`: Модульная структура, каждая папка (chat, tasks, settings, commands) содержит свои `components`, `stores`, `composables`, `utils` и `types`.
  - `src/renderer/components/`: Общие переиспользуемые UI-компоненты (например, UI-кит A.R.C., кнопки, инпуты).
  - Паттерн *Модульный Bootstrap*: Инициализация плагинов Vue и Pinia разнесена по папкам `plugins/` и `mocks/`.
- **Shared layer** — `src/shared/`:
  - Общие TypeScript-типы и интерфейсы.
  - Контракты данных.
  - IPC channel definitions (`channels.ts`).
  - Общие системные константы.
  - Утилиты валидации и другие контракты, используемые Main и Renderer.

## 2. Модульность и Размеры (Strict Limits)
- Любой файл с логикой (components, composables, main services) не должен превышать **400 строк**.
- Любой файл с данными (registry, config, interfaces) не должен превышать **800 строк**.
- Не создавайте "файлы-мусорки". Вместо этого разделяйте на `xxx.registry.ts` (данные), `xxx.utils.ts` (чистые функции), `useXxx.ts` (логика связывания).

## 3. Правила Именования
- Компоненты Vue: `PascalCase` (напр., `MusicCapsuleWidget.vue`, `ProvidersSection.vue`).
- Composables: `camelCase`, начинаются с `use` (напр., `useVoiceCommands.ts`, `useReactor3D.ts`).
- Сервисы (Main): `kebab-case` + `.service.ts` или `camelCase` если это класс-синглтон (напр., `ai.service.ts`, `MacroExecutor.ts`).
- Сторы (Pinia): `kebab-case` + `.store.ts` (напр., `tasks.store.ts`).

## 4. Архитектурные аудиты и целевые спецификации (`ARC-078` Phase 3)
- **[`ARC-079` — Контур `Decision -> Action -> Executor` и планировщик шагов (`ObjectiveEngine`)](./adr/ARC-079-decision-action-executor-lifecycle.md):** read-only аудит `DecisionGovernor.ts`, `DecisionEngine.ts`, `ObjectiveExecutionLoop.ts` и защищённого `ObjectiveEngine.ts:752–802`. Специфицирует введение детерминированной машины состояний `ActionExecutionRecord` (`PROPOSED -> APPROVED -> DISPATCHED -> EXECUTING -> VERIFYING -> COMPLETED | FAILED | ROLLED_BACK`) и удаление синтетического fallback-шага `READ_FILE` на `src/renderer/components/reactor/ReactorCore.vue` при пустом разборе плана.
- **[`ARC-080` — Контракт калибровки микрофона (`voice:calibration-*` IPC ↔ `useMicTest.ts`)](./adr/ARC-080-voice-calibration-ipc-alignment.md):** read-only аудит `src/main/ipc/voice.ipc.ts:337–368`, `src/main/preload/preload-voice-stt.ts:53–55` и `src/renderer/features/settings/composables/useMicTest.ts`. Специфицирует связывание реального 3-секундного замера RMS/FFT (`MediaRecorder` `audio/webm` + `AnalyserNode`) с IPC-каналом `voice:calibration-stop` вместо возврата статических чисел-заглушек.
- **[`ARC-082` — Миграция движка Electron на поддерживаемую мажорную ветку и верификация Native ABI](./adr/ARC-082-electron-supported-major-migration.md):** спецификация обновления поставляемого runtime-движка `electron@^34.3.0` (`END_OF_SUPPORT`) до актуальной поддерживаемой ветки Electron и проверки Dual-ABI аддонов (`better-sqlite3`, `sherpa-onnx-node`, `node-llama-cpp`).
