# A.R.C. — Политика безопасности, директивы CSP и модель угроз (`docs/security.md`)

## 1. Граница доверия Electron (`BrowserWindow` и Origin Boundary)

Активная фабрика главного окна расположена в `src/main/index.ts` и использует единый модуль политики `src/main/services/security/electron-security.util.ts` совместно с `src/shared/config/csp.config.ts`:

- **Изоляция `BrowserWindow`:** явно заданы `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, `webviewTag: false`. Preload-скрипты (`src/main/preload.ts`, `preload-tts.ts`, `preload-dialog.ts`) используют исключительно `contextBridge` и `ipcRenderer` без Node-модулей.
- **Канонический `file://` origin (`isTrustedFileUrl` / `isTrustedOrigin`):** в production `file://` принимается только при строгом вхождении декодированного пути внутрь канонического каталога рендерера (`resolveTrustedRendererRoot(__dirname)` → `out/renderer`), с запретом UNC-хостов (`file://host/share`), `..`, percent-encoded traversal (`%2e`, `%2f`, `%5c`, `%00`), sibling-prefix обходов и fail-closed отказом при отсутствии `trustedFileRoot`.
- **Разрешения сессии (`media`):** `setPermissionRequestHandler` и `setPermissionCheckHandler` разрешают только `media` и только для доверенного origin главного окна.
- **Контроль навигации и всплывающих окон:**
  - `will-navigate` блокирует переходы на любые URL вне доверенного origin;
  - `will-attach-webview` безусловно отклоняется;
  - `setWindowOpenHandler` всегда возвращает `{ action: 'deny' }`, передавая в `shell.openExternal()` только URL, прошедшие `isSafeExternalHttpUrl()` (`new URL`, протокол строго `http:` или `https:`, без встроенных учётных данных и управляющих символов).
- **Доступ к DevTools в production (`isDevToolsAllowed`):** в packaged/production сборке DevTools (включая `F12` и `Ctrl+Shift+I`) отключены (`webPreferences.devTools = false` и блокировка `before-input-event`). Включение допускается только в dev-режиме или явным флагом `--debug` / переменной окружения `ARC_ALLOW_DEVTOOLS=1`.
- **Approval IPC (`ApprovalService`):** проверка `event.sender`, `mainFrame` и origin привязана к тому же каноническому `trustedFileRoot` главного окна.

## 2. Content Security Policy (`PROD_CSP` и `getHttpCspPolicy`)

Конфигурация CSP определяется централизованно в `src/shared/config/csp.config.ts` и применяется как в `<meta http-equiv="Content-Security-Policy">` (`electron.vite.config.ts`), так и в HTTP-заголовках (`onHeadersReceived` с добавлением `frame-ancestors 'none';`):

| Директива | Политика в `PROD_CSP` | Обоснование / модель угроз |
|---|---|---|
| `default-src` | `'self' blob: data:` | Запрет загрузки произвольных удалённых ресурсов по умолчанию |
| `script-src` | `'self' 'unsafe-eval' blob: 'wasm-unsafe-eval'` | `'unsafe-inline'` удалён. `'wasm-unsafe-eval'` нужен для ONNX/WASM STT (`whisper.worker.ts`). `'unsafe-eval'` временно сохранён **только** из-за `litegraph.js` и `onnxruntime-web` (см. долг ниже) |
| `worker-src` | `'self' blob:` | Web Workers и AudioWorklet бандлятся локально |
| `style-src` | `'self' 'unsafe-inline'` | Динамические `:style` привязки Vue и стили канвы `litegraph.js` (`fonts.googleapis.com` удалён, все шрифты локальные) |
| `img-src` | `'self' data: blob: https://*.userapi.com https://*.vkuserphoto.net https://*.vk-cdn.net https://*.vk.com https://*.vk.ru https://*.mycdn.me` | Широкий `https:` убран; разрешены локальные ресурсы, вложения чата (`data:`/`blob:`) и CDN обложек VK Музыки |
| `connect-src` | `'self' data: blob: http://127.0.0.1:* http://localhost:* https://huggingface.co https://*.huggingface.co https://hf.co https://*.hf.co https://hf-mirror.com https://*.hf-mirror.com` | Широкие `https:`, `ws:`, `wss:` и внешние LLM API убраны (облачные провайдеры вызываются из Main IPC). Оставлены локальные порты (Ollama/локальные health-пробы) и HuggingFace/mirror для браузерного fallback `whisper.worker.ts` |
| `media-src` | `'self' blob: data: http://127.0.0.1:* http://localhost:* https://*.freecodecamp.org` | Широкий `https:` убран; разрешены локальный TTS-аудиопоток и ретрансляторы CodeRadio |
| `font-src` | `'self' data:` | Все шрифты (`Inter`, `JetBrains Mono`, `Onest`, `Tektur`) упакованы локально в `src/renderer/assets/fonts/` |
| `object-src`, `base-uri`, `form-action`, `frame-ancestors` | `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, HTTP `frame-ancestors 'none'` | Блокировка плагинов, подмены `<base>`, отправки форм наружу и встраивания во фреймы |

## 3. Узкое CORS-исключение HuggingFace (`shouldRewriteHuggingFaceCors`)

Защищённый голосовой контур (`useVoice.ts`) запускает браузерный Web Worker `src/renderer/workers/whisper.worker.ts` (`@xenova/transformers`). Чтобы не ломать этот fallback и при этом убрать широкий wildcard-перехват по подстроке:

- В Main-процессе (`electron-security.util.ts`) `Access-Control-Allow-Origin: *` выставляется **только** при одновременном выполнении условий:
  1. Протокол целевого URL строго `https:` без встроенных учётных данных.
  2. Hostname строго входит в allowlist (`huggingface.co`, `*.huggingface.co`, `hf.co`, `*.hf.co`, `hf-mirror.com`, `*.hf-mirror.com`).
  3. Если доступны `details.webContents` или `details.initiator` (кроме opaque `'null'` / `'file://'`), они обязаны проходить проверку `isTrustedOrigin`.
- Все автозагрузки STT/TTS моделей (Sherpa, GigaAM, Silero) выполняются в Main-процессе через `network-security.util.ts` с pin-манифестом SHA-256 и защитой от SSRF/DNS rebinding (`S2-04`).

## 4. Зафиксированный технический долг CSP и компенсирующие меры (`PROD_CSP`)

Полная инвентаризация ослаблений `PROD_CSP` (`src/shared/config/csp.config.ts`) и компенсирующих контуров защиты:

1. **`'unsafe-eval'` в `script-src`**:
   - **Причина сохранения:** компиляция шаблонов/графов в `litegraph.js` (`useMacroEditor.ts`, защищённая зона) и динамическая инициализация `onnxruntime-web` (`whisper.worker.ts`).
   - **Компенсирующие меры:** полное удаление `'unsafe-inline'` из `script-src`; строгая изоляция рендерера (`nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`); валидация `isTrustedOrigin` на всех IPC-каналах; санитизация HTML через `DOMPurify` (`dompurify`).
2. **`'wasm-unsafe-eval'` в `script-src`**:
   - **Причина сохранения:** выполнение локальных WebAssembly-модулей ONNX Runtime в `whisper.worker.ts`.
   - **Компенсирующие меры:** загрузка скриптов разрешена только из `'self'` и локальных `blob:` воркеров (`default-src 'self' blob: data:`, `object-src 'none'`, `base-uri 'self'`).
3. **`blob:` в `script-src`, `worker-src`, `media-src`, `img-src`, `connect-src`**:
   - **Причина сохранения:** создание бандлированных Web Workers / AudioWorklet, буферизация синтезированного TTS-аудио (`URL.createObjectURL`) и локальные превью медиа-вложений.
   - **Компенсирующие меры:** `blob:`-ресурсы наследуют origin только доверенного главного окна (`out/renderer`); внешняя навигация (`will-navigate`) и `window.open` (`setWindowOpenHandler`) заблокированы.
4. **`'unsafe-inline'` в `style-src`**:
   - **Причина сохранения:** реактивные `:style` привязки Vue 3 HUD и динамическое позиционирование узлов канвы `litegraph.js`.
   - **Компенсирующие меры:** все шрифты загружаются локально (`font-src 'self' data:`), внешние табличные стили запрещены.

---

## 5. Аудит зависимостей (`docs/security-audit-2026-12-08.json`) и статус поддержки движка Electron (`ARC-082`)

Регулярный снимок `npm audit --json` после синхронизации `package-lock.json` (перенос `jimp` в `devDependencies`, пиннинг `electron-builder@26.15.3`) сохранён в [`docs/security-audit-2026-12-08.json`](security-audit-2026-12-08.json).

### 5.1. Сводка `npm audit` (снимок `2026-12-08`)

- **Записи уязвимых пакетов (`metadata.vulnerabilities`):** всего **`42`** пакета (`critical: 3`, `high: 22`, `moderate: 17`, `low: 0`, `info: 0`) при графе зависимостей `prod: 286`, `dev: 392`, `optional: 52`, `peer: 17` (`total: 698`).
- **Уникальные идентификаторы GHSA (`via[].url`):** всего **`152`** уникальных консультативных бюллетеня GitHub Security Advisory (большинство сосредоточено в кумулятивной истории `electron` и `vite`/`vitest`).
- **Критичные и высокоприоритетные цепочки и их статус в runtime:**
  1. **`electron` (`^34.3.0`, `high`, 125+ GHSA в кумулятивном диапазоне `<39.x`):**
     - **Классификация:** **Shipped Runtime Engine** (`arc:dependencyCategory = 'shipped-runtime-engine'` в `dist/sbom-cyclonedx.json`). В отличие от сборочных утилит, бинарный движок Electron поставляется внутри каждого Windows-дистрибутива (`ARC-Setup-1.0.12-x64.exe`, `ARC-Portable-1.0.12-x64.exe`).
     - **Статус поддержки:** ветка Electron `34.x` достигла End-of-Support (`2025-06-23`) согласно официальной политике поддержки 3 последних стабильных мажорных веток Electron (`https://releases.electronjs.org`).
     - **Релизный гейт (`verify-windows-qa-bundle.cjs` + `.github/workflows/release.yml`):** валидатор динамически сверяет установленную версию Electron с официальным фидом релизов Electron. При статусе `END_OF_SUPPORT` или `SUPPORT_STATUS_UNVERIFIED` флаг `publicDistributionAllowed` принудительно выставляется в `false`, а Stage 2 (`publish-release`) блокирует снятие статуса Draft без валидного owner-signed `electronEosRiskAcceptance`, привязанного к тикету миграции [`docs/adr/ARC-082-electron-supported-major-migration.md`](adr/ARC-082-electron-supported-major-migration.md).
  2. **Цепочка `tar` / `simple-git` / `cross-spawn` через `node-llama-cpp -> cmake-js` (`critical` / `high`):**
     - **Анализ достижимости:** `node-llama-cpp@3.19.0` включает `cmake-js` и `simple-git` для fallback-компиляции `llama.cpp` из исходников при отсутствии prebuilt-бинаря. В продакшн-поставке Windows x64 используются готовые нативные бинарные пакеты `@node-llama-cpp/win-x64*`; `cmake-js`, `tar` и `simple-git` **не вызываются** в runtime и не обрабатывают недоверенные архивы или git-репозитории от внешних пользователей.
  3. **Сборочные и тестовые зависимости (`jimp`, `electron-builder`, `app-builder-lib`, `@electron/asar`, `vite`, `vitest`):**
     - **Анализ достижимости:** `jimp` перенесён в `devDependencies` (используется исключительно скриптом `scripts/generate-arc-icons.cjs` на этапе генерации `build/icon.png` и `build/icon.ico` из доверенного SVG в `TitleBar.vue`) и исключён из runtime-бандла и SBOM. Пакеты `electron-builder@26.15.3`, `vite` и `vitest` исполняются только в CI/dev-среде и не входят в `app.asar`.
  4. **Runtime-зависимости (`axios`, `ws`, `dompurify`, `systeminformation`, `@xenova/transformers` / `onnxruntime-web` / `protobufjs`):**
     - **Компенсирующие меры:** все сетевые вызовы в Main ограничены allowlist-проверкой `network-security.util.ts` и SHA-256 пиннингом моделей (`model-supply-chain.manifest.ts`); `systeminformation` вызывается только с фиксированными внутренними параметрами без пользовательского ввода в shell; плановое обновление минорных версий зафиксировано в роадмапе `ARC-082`.
