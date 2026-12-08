# A.R.C. v1.0.12 RC — Пошаговый пакет передачи для Windows QA (Handoff Runbook)

> **Назначение:** самодостаточная инструкция для владельца проекта по закрытию оставшихся релизных ворот на реальной Windows 10/11 и в GitHub Actions (`S0-04`, `S0-05`, `S4-01`..`S4-06`).  
> **Связанные документы:** `docs/WINDOWS-RELEASE-QA-PROTOCOL.md`, `docs/release-status-registry.json`, `docs/release-notes-v1.0.12-rc.md`, `ARC_RELEASE_HARDENING_TZ.md`.

---

## Шаг 1. Проверка GitHub Actions CI и Branch Protection (`S0-04`, `S3-10`, `S3-12`)

1. Откройте последний прогон workflow **`CI Gate`** (`.github/workflows/ci.yml`) на ветке `main` после пуша актуального коммита.
2. Убедитесь, что обе джобы зелёные:
   - `Lint, Architecture, Test & Build Validation` (`ubuntu-latest`);
   - `Package Windows x64 (NSIS & Portable)` (`windows-latest`), включая `verify-win-artifacts.ps1 -SelfTest`, `windows-soak-harness.ps1 -SelfTest`, `verify-win-artifacts.ps1` и `npm run generate:sbom`.
3. Убедитесь, что обычный push в `main` **не создал** GitHub Release.
4. Скачайте единый workflow-артефакт `arc-windows-x64-<sha>` и распакуйте его в локальную папку, например `C:\ARC-QA\dist\`:
   - `ARC-Setup-1.0.12-x64.exe` + `.blockmap`;
   - `ARC-Portable-1.0.12-x64.exe`;
   - `SHA256SUMS.txt`;
   - `ARTIFACT_VERIFICATION.json`;
   - `sbom-cyclonedx.json`.
5. В настройках репозитория GitHub (**Settings → Branches → Branch protection rules → `main`**) включите обязательные status checks: `Lint, Architecture, Test & Build Validation` и `Package Windows x64 (NSIS & Portable)`.

**Критерий шага 1:** ссылка на зелёный GitHub Actions run + распакованные 6 файлов артефактов + `signing_status: "UNSIGNED"` (ожидаемо до подключения сертификата) в `ARTIFACT_VERIFICATION.json`.

---

## Шаг 2. Preflight-фиксация машины и сверка SHA-256 (`S0-05`, `S4-03`)

В PowerShell из корня репозитория (или с путями к скриптам) выполните:

```powershell
# 1. Проверка SHA-256 скачанных EXE против SHA256SUMS.txt
Get-Content C:\ARC-QA\dist\SHA256SUMS.txt
Get-FileHash C:\ARC-QA\dist\ARC-Setup-1.0.12-x64.exe -Algorithm SHA256
Get-FileHash C:\ARC-QA\dist\ARC-Portable-1.0.12-x64.exe -Algorithm SHA256

# 2. Сбор паспорта тестовой Windows-машины для NSIS и Portable (targetType="NSIS" | "Portable", os.build, non-admin, artifact.sha256)
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/windows-qa-preflight.ps1 `
  -Mode preflight `
  -TargetType NSIS `
  -ArtifactPath C:\ARC-QA\dist\ARC-Setup-1.0.12-x64.exe `
  -OutputDir C:\ARC-QA\evidence\preflight

pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/windows-qa-preflight.ps1 `
  -Mode preflight `
  -TargetType Portable `
  -ArtifactPath C:\ARC-QA\dist\ARC-Portable-1.0.12-x64.exe `
  -OutputDir C:\ARC-QA\evidence\preflight
```

**Критерий шага 2:** SHA-256 обоих EXE совпадают с `SHA256SUMS.txt`; в `C:\ARC-QA\evidence\preflight\` созданы файлы `qa-preflight-nsis-*.json` и `qa-preflight-portable-*.json` на Windows 10 (`os.build: "19045"`) и Windows 11 (`os.build: "22631"` или `"26100"`, всего 4 отчёта).

---

## Шаг 3. Чистая установка и проверка матрицы окружений (`S0-05`, `S4-03`, `§12.2`)

Проверьте **отдельно** `ARC-Setup-1.0.12-x64.exe` (NSIS) и `ARC-Portable-1.0.12-x64.exe` (Portable) на чистой Windows 10 и Windows 11 x64 (обычная учётная запись без прав администратора, `asInvoker`):

1. **Установка NSIS:** убедитесь, что установщик не требует UAC elevation по умолчанию, создаёт фирменные иконки/ярлыки A.R.C. и запускается без crash loop.
2. **Запуск Portable:** запустите из отдельной папки с пробелами и кириллицей (например, `C:\Users\Тест Пользователь\ARC Тест\`), убедитесь в загрузке `better-sqlite3` без неожиданного `DB_SAFE_MODE`.
3. **Первый запуск без моделей, Python и FFmpeg:**
   - убедитесь, что окно становится интерактивным сразу без скрытой фоновой загрузки моделей или создания `venv`/`pip install`;
   - в Мастере первого запуска проверьте точные размеры компонентов, отмену загрузки без частичных файлов в финальном каталоге и возможность нажать «Позже» / «Продолжить без голоса»;
   - в **Настройки → Система → Диагностика и логи** сверьте `app.version` (`1.0.12`) и полный 40-символьный `app.commit` с SHA вашего GitHub Actions run, нажмите **Экспорт диагностики** и сохраните JSON (`arc-diagnostics-*.json`) в `C:\ARC-QA\evidence\diagnostics\` (по одному отчёту с Windows 10 и Windows 11).
4. **Приватность TTS и SAPI:**
   - убедитесь, что `Разрешить облачный резерв (Edge TTS)` выключен по умолчанию;
   - в локальном / офлайн-режиме проверьте озвучку через Windows SAPI на профиле с кириллицей и пробелами.
5. **Безопасность и целостность данных (`S1-01`..`S1-05`):**
   - сохраните тестовый API-ключ → перезапустите A.R.C. → убедитесь, что ключ расшифровывается через DPAPI и `secrets.json` не содержит plaintext;
   - создайте/отредактируйте задачу → перезапустите A.R.C. → убедитесь, что изменения сохранены в SQLite;
   - проверьте в **Настройки → Модули**, что `Agent Swarm`, `MCP`, `Architecture`, `Sandbox` отображаются строго как «Запланировано в v1.1».

---

## Шаг 4. Upgrade, сохранность данных и деинсталляция (`S4-02`)

На машине с уже настроенной предыдущей версией A.R.C. (с задачами, чатами, ключами DPAPI и макросами):

```powershell
# 1. Снимок userData ДО обновления
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/windows-qa-preflight.ps1 `
  -Mode snapshot-before `
  -OutputDir C:\ARC-QA\evidence\upgrade
```

2. Установите `ARC-Setup-1.0.12-x64.exe` поверх текущей версии, запустите A.R.C., проверьте наличие всех задач, диалогов, ключей провайдеров и миграцию БД (`v8`), затем штатно закройте приложение.

```powershell
# 2. Снимок userData ПОСЛЕ обновления
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/windows-qa-preflight.ps1 `
  -Mode snapshot-after `
  -OutputDir C:\ARC-QA\evidence\upgrade

# 3. Автоматическая сверка сохранности критичных активов через scripts/compare-qa-snapshots.cjs
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/windows-qa-preflight.ps1 `
  -Mode compare-snapshots `
  -Scenario upgrade `
  -BeforeSnapshotPath C:\ARC-QA\evidence\upgrade\qa-snapshot-before-<ts>.json `
  -AfterSnapshotPath C:\ARC-QA\evidence\upgrade\qa-snapshot-after-<ts>.json `
  -OutputDir C:\ARC-QA\evidence\upgrade
```

3. Выполните стандартную деинсталляцию A.R.C. через «Приложения и возможности» и повторите `snapshot-before` / `snapshot-after` + `compare-snapshots -Scenario uninstall -OutputDir C:\ARC-QA\evidence\uninstall`:
   - убедитесь, что приложение и ярлыки удалены, а `%APPDATA%\a.r.c.` (`arc.db`, `secrets.json`, `tts-policy.json`, `config/ai-providers.json`, `macros`, `models`, `tts_dicts`, `backups`) **полностью сохранены** (`scenario: "uninstall"`, `verdict: "PASS"`, `failures: []`).

---

## Шаг 5. Реальный Multi-Process Soak (2 часа на Win11 + 15 мин smoke на Win10) и UX-матрица (`S4-01`, `S4-04`)

### 5.1. Запуск 2-часового soak-прогона на Windows 11 и 15-минутного smoke-прогона на Windows 10

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/windows-soak-harness.ps1 `
  -ExecutablePath "$env:LOCALAPPDATA\Programs\A.R.C.\A.R.C..exe" `
  -DurationMinutes 120 `
  -IntervalSeconds 15 `
  -OutputDir C:\ARC-QA\evidence\soak `
  -GracefulStopAtEnd
```

Во время прогона переключайте маркер текущего сценария командой:

```powershell
Set-Content -Path C:\ARC-QA\evidence\soak\run-<id>\scenario-marker.txt -Value "idle_30m"
```

Последовательно пройдите все 11 сценариев из `docs/WINDOWS-RELEASE-QA-PROTOCOL.md` (§1):  
`idle_30m`, `chat_stream_cancel`, `stt_mic_30m`, `tts_repeat_playback`, `concurrency_chat_stt_tts`, `eco_minimized_background`, `workspace_modals_reopen`, `provider_outage_recovery`, `network_loss_download`, `sleep_resume_lock_unlock`, `shutdown_active_tasks`.

**Критерий шага 5.1:** анализатор `scripts/soak-report-analyzer.cjs` автоматически записывает `soak-analysis.json` внутрь `C:\ARC-QA\evidence\soak\run-<id>\` (`verdict: "PASS"`, `summary.resources.orphanCount === 0`, `summary.resources.fatalErrors === 0`, `summary.scenarios.missing: []`). На Windows 10 выполните 15-минутный прогон (`-DurationMinutes 15`) и сохраните его директорию `run-<id>\soak-analysis.json` в `C:\ARC-QA\evidence\soak\`.

### 5.2. UX-матрица (`S4-04`)
Снимите скриншоты главных экранов (Core, Settings → Интеллект Master–Detail, Модули, ApprovalDialog) и сохраните в `C:\ARC-QA\evidence\screenshots\` для 4 режимов:
- `1920×1080 @ 100%` (`screenshots/1920x1080_100.png`);
- `1366×768 @ 100%` (`screenshots/1366x768_100.png`);
- `1366×768 @ 125%` (`screenshots/1366x768_125.png`);
- `1280×720 @ 100%` (`screenshots/1280x720_100.png`).

---

## Шаг 6. Рекурсивная 8-Gate Валидация и Двухстадийный Release Sign-Off (`S4-06`, `ARC-078`)

Валидатор `scripts/verify-windows-qa-bundle.cjs` рекурсивно обходит поддиректории `C:\ARC-QA\evidence\` (`preflight/`, `diagnostics/`, `upgrade/`, `uninstall/`, `soak/run-*/`, `screenshots/`) — ручное «сплющивание» папок не требуется. Все пути в `validatedFiles` и `manual-qa-signoff.json#evidenceFiles` записываются относительно корня `C:\ARC-QA\evidence\`:

| Гейт (`result.gates`) | Расположение и схема продюсера в `C:\ARC-QA\evidence\` | Требование валидатора |
|---|---|---|
| 1. `ciArtifacts` | `SHA256SUMS.txt`, `ARTIFACT_VERIFICATION.json` (`scripts/verify-win-artifacts.ps1`), `sbom-cyclonedx.json` (+ сверка `.exe` и `.blockmap` через `--artifacts-dir`) | `version === "1.0.12"`, полный 40-символьный `commit`, объект `artifacts: { nsis, portable, mainExe }` с полем `size >= 50000000` для инсталляторов и совпадением SHA-256 |
| 2. `cleanOsPreflight` | 4 отчёта `preflight/qa-preflight-*.json` (`scripts/windows-qa-preflight.ps1`: `Win10+NSIS`, `Win10+Portable`, `Win11+NSIS`, `Win11+Portable`) | Реальная схема продюсера: `mode: "preflight"`, `targetType: "NSIS" \| "Portable"`, `os.build` (`19045`, `22631`, `26100`), `os.version`, `os.caption`, `os.arch`, `environment.isAdministrator: false`, `artifact.file`, `artifact.sizeBytes` и `artifact.sha256` |
| 3. `diagnosticsProvenance` | 2 отчёта `diagnostics/arc-diagnostics-*.json` (`DiagnosticsService.collectReport`: 1 Win10 и 1 Win11) | Реальный контракт `DiagnosticsReport`: `app.version === "1.0.12"`, 40-символьный `app.commit`, `app.platform === "win32"`, `app.arch === "x64"`, `system.osRelease` (`10.0.19045` и `10.0.22631`/`26100`), `storage.dbStatus` (`engine: "sqlite"`, `storageStatus: "PERSISTENT_SQLITE"`, `isSafeMode: false`, `readOnly: false`) |
| 4. `upgradePreservation` | 1 отчёт `upgrade/qa-diff-upgrade-*.json` (`scripts/compare-qa-snapshots.cjs`) | Реальная схема компаратора: `scenario: "upgrade"`, `verdict: "PASS"`, `failures: []`, `assetDiffs` подтверждает сохранность `arc.db`, `secrets.json` и всех критических активов |
| 5. `uninstallPreservation` | 1 отчёт `uninstall/qa-diff-uninstall-*.json` (`scripts/compare-qa-snapshots.cjs`) | Реальная схема компаратора: `scenario: "uninstall"`, `verdict: "PASS"`, `failures: []`, все критические активы (`arc.db`, `secrets.json` и др.) имеют статус `"unchanged"` |
| 6. `multiProcessSoak` | 2 отчёта `soak/run-*/soak-analysis.json` (`scripts/soak-report-analyzer.cjs`): Win11 (`summary.durationSec >= 7200`) и Win10 (`summary.durationSec >= 900`) | Реальная схема анализатора: `verdict: "PASS"`, `summary.hardwareBaseline.osBuild` и `osCaption`, `summary.resources.orphanCount === 0`, `summary.resources.fatalErrors === 0`, непустой `summary.scenarios.completed` и пустой `summary.scenarios.missing` |
| 7. `uxScreenshots` | 4 изображения в `screenshots/`: `1920x1080_100.*`, `1366x768_100.*`, `1366x768_125.*`, `1280x720_100.*` | Валидные бинарные заголовки PNG/JPEG/WebP, отсутствие лишних файлов |
| 8. `manualQaSignoff` | `manual-qa-signoff.json` | `schemaVersion: 1`, `expectedVersion: "1.0.12"`, 40-символьный `expectedCommit`, `verdict: "APPROVED"`, относительные пути и SHA-256 в `evidenceFiles` для гейтов 2–7 и валидный `electronEosRiskAcceptance` от владельца `DdepRest` |

### Локальная проверка перед загрузкой в Draft Release

```powershell
node scripts/verify-windows-qa-bundle.cjs `
  --verify-release-gate `
  --dir C:\ARC-QA\evidence `
  --artifacts-dir C:\ARC-QA\dist `
  --expected-version 1.0.12 `
  --expected-commit <full-commit-sha> `
  --authenticated-owner DdepRest `
  --actor DdepRest `
  --triggering-actor DdepRest `
  --out C:\ARC-QA\qa-release-gate-report.json
```

### Двухстадийная публикация через `.github/workflows/release.yml`

1. **Stage 1 (`prepare-draft-release`):** при пуше тега `v1.0.12` (или `workflow_dispatch` с `action=prepare_draft`) GitHub Actions собирает Windows-инсталляторы, запускает `scripts/verify-win-artifacts.ps1 -Commit <full-commit-sha>` и создаёт **только черновик релиза (`Draft Release`)** с 7 артефактами.
2. **Загрузка QA-архива:** упакуйте структуру `C:\ARC-QA\evidence\` в архив `ARC-Windows-QA-Bundle-<full-commit-sha>.zip` и загрузите его в Draft Release `v1.0.12`:
   ```powershell
   Compress-Archive -Path C:\ARC-QA\evidence\* -DestinationPath C:\ARC-QA\ARC-Windows-QA-Bundle-<full-commit-sha>.zip -Force
   gh release upload v1.0.12 C:\ARC-QA\ARC-Windows-QA-Bundle-<full-commit-sha>.zip --clobber
   ```
3. **Stage 2 (`publish-release`):** запустите workflow `Release Packaging` вручную (`workflow_dispatch`) с `action=publish` и `tag_name=v1.0.12` от имени владельца `DdepRest`. Джоба проверяет, что и `github.actor`, и `github.triggering_actor` равны `github.repository_owner` (`DdepRest`), скачивает бинарники и `ARC-Windows-QA-Bundle-<full-commit-sha>.zip` из Draft Release, выполняет 8-gate проверку `--verify-release-gate`, удаляет приватный архив `ARC-Windows-QA-Bundle-<full-commit-sha>.zip` из релиза и снимает флаг Draft (`--draft=false`).
