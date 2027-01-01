import path from 'path';
import { app } from 'electron';
import fs from 'fs';
import {
    openOrRecoverSqliteDatabase,
    type DatabaseHealthStatus,
    type QuarantineFsHooks
} from './database-recovery.util';
import {
    runDatabaseMigrations,
    type MigrationRunnerOptions
} from './database-migrations.runner';
import { CORE_EMPTY_SCHEMA_DDL } from './database-migrations.registry';
import { getDatabaseEngineMetadata } from './database-engine-metadata';
import { JSONStatement } from './database-json-statement';
import { JSONDatabase } from './database-json.fallback';

export { JSONStatement, JSONDatabase };

export class DatabaseService {
    public static db: any;
    public static healthStatus: DatabaseHealthStatus = {
        mode: 'NORMAL',
        isSafeMode: false,
        readOnly: false,
        storageStatus: 'PERSISTENT_SQLITE',
        engine: 'sqlite',
        dbPath: '',
        ...getDatabaseEngineMetadata('sqlite', 'PERSISTENT_SQLITE'),
        timestamp: new Date().toISOString()
    };

    public static getHealthStatus(): DatabaseHealthStatus {
        return this.healthStatus;
    }

    public static isSafeMode(): boolean {
        return Boolean(this.healthStatus?.isSafeMode);
    }

    public static initWithConfig(config: {
        dbPath: string;
        backupRootDir?: string;
        DatabaseClass?: any;
        isTestEnv?: boolean;
        isPackaged?: boolean;
        allowDevJsonFallback?: boolean;
        retryDelaysMs?: number[];
        waitFn?: (ms: number) => void;
        fsHooks?: QuarantineFsHooks;
        migrationOptions?: Omit<MigrationRunnerOptions, 'dbPath' | 'backupRootDir' | 'DatabaseClass'>;
    }): DatabaseHealthStatus {
        const {
            dbPath,
            DatabaseClass,
            isTestEnv = false,
            isPackaged = true,
            allowDevJsonFallback = false,
            retryDelaysMs,
            waitFn,
            fsHooks,
            migrationOptions
        } = config;
        const backupRootDir =
            config.backupRootDir ||
            path.join(path.dirname(path.dirname(dbPath)), 'backups');

        if (isTestEnv) {
            if (DatabaseClass) {
                this.db = new DatabaseClass(':memory:');
                this.healthStatus = {
                    mode: 'TEST_MEMORY',
                    isSafeMode: false,
                    readOnly: false,
                    storageStatus: 'TEST_EPHEMERAL',
                    engine: 'sqlite-memory',
                    dbPath: ':memory:',
                    ...getDatabaseEngineMetadata('sqlite-memory', 'TEST_EPHEMERAL'),
                    timestamp: new Date().toISOString()
                };
            } else {
                this.db = new JSONDatabase('test_arc_fallback.json', { isTestMode: true });
                this.healthStatus = {
                    mode: 'TEST_MEMORY',
                    isSafeMode: false,
                    readOnly: false,
                    storageStatus: 'TEST_EPHEMERAL',
                    engine: 'json-test',
                    dbPath: 'test_arc_fallback.json',
                    ...getDatabaseEngineMetadata('json-test', 'TEST_EPHEMERAL'),
                    timestamp: new Date().toISOString()
                };
            }
            this.initTables({
                dbPath: isTestEnv ? ':memory:' : dbPath,
                backupRootDir,
                DatabaseClass,
                ...migrationOptions
            });
            return this.healthStatus;
        }

        if (!DatabaseClass) {
            const sqliteFileExists = Boolean(dbPath && dbPath !== ':memory:' && fs.existsSync(dbPath));
            if (!isPackaged && allowDevJsonFallback && !sqliteFileExists) {
                const jsonDb = new JSONDatabase(dbPath, { inMemoryOnly: false, isTestMode: false });
                this.db = jsonDb;
                this.healthStatus = {
                    mode: 'DEGRADED',
                    isSafeMode: false,
                    readOnly: false,
                    storageStatus: 'PERSISTENT_JSON_DEGRADED',
                    engine: 'json-degraded',
                    dbPath: jsonDb.getDbFilePath(),
                    ...getDatabaseEngineMetadata('json-degraded', 'PERSISTENT_JSON_DEGRADED'),
                    errorCategory: 'OTHER_ERROR',
                    errorCode: 'SQLITE_NATIVE_MISSING_DEV_JSON',
                    errorMessage:
                        'Native better-sqlite3 module unavailable in dev mode; using limited JSON fallback without ACID transactions.',
                    userNotice:
                        'Нативный драйвер SQLite (better-sqlite3) недоступен. Включён ограниченный dev-режим JSON fallback (без ACID-транзакций, rollback и FTS5).',
                    timestamp: new Date().toISOString()
                };
                this.initTables({
                    dbPath: '',
                    backupRootDir,
                    ...migrationOptions
                });
                return this.healthStatus;
            }

            const safeDb = new JSONDatabase(dbPath, { inMemoryOnly: true });
            this.db = safeDb;
            this.healthStatus = {
                mode: 'DB_SAFE_MODE',
                isSafeMode: true,
                readOnly: true,
                storageStatus: 'VOLATILE_STORAGE',
                engine: 'json-safe-mode',
                dbPath,
                ...getDatabaseEngineMetadata('json-safe-mode', 'VOLATILE_STORAGE'),
                errorCategory: 'OTHER_ERROR',
                errorCode: 'SQLITE_NATIVE_MISSING',
                errorMessage: sqliteFileExists && !isPackaged
                    ? 'Native better-sqlite3 module unavailable while existing arc.db is present on disk.'
                    : 'Native better-sqlite3 module is unavailable in production runtime.',
                userNotice:
                    'Драйвер SQLite недоступен. Активирован защищённый диагностический режим DB_SAFE_MODE (запись заблокирована).',
                timestamp: new Date().toISOString()
            };
            this.bootstrapSafeModeTables(safeDb);
            safeDb.enableSafeModeWriteLock();
            return this.healthStatus;
        }

        const outcome = openOrRecoverSqliteDatabase({
            dbPath,
            backupRootDir,
            DatabaseClass,
            retryDelaysMs,
            waitFn,
            fsHooks
        });

        this.healthStatus = {
            ...outcome.health,
            ...getDatabaseEngineMetadata(outcome.health.engine, outcome.health.storageStatus)
        };

        if (outcome.instance) {
            this.db = outcome.instance;
            const migResult = runDatabaseMigrations(this.db, {
                dbPath,
                backupRootDir,
                DatabaseClass,
                ...migrationOptions
            });

            if (migResult.ok) {
                this.healthStatus.schemaVersion = migResult.status.currentVersion;
                this.healthStatus.migration = migResult.status;
                if (migResult.status.backupDir && !this.healthStatus.backupPath) {
                    this.healthStatus.backupPath = migResult.status.backupDir;
                }
            } else {
                try {
                    if (typeof outcome.instance.close === 'function') {
                        outcome.instance.close();
                    }
                } catch {
                    // ignore close errors
                }
                const safeDb = new JSONDatabase(dbPath, { inMemoryOnly: true });
                this.db = safeDb;
                this.bootstrapSafeModeTables(safeDb);
                safeDb.enableSafeModeWriteLock();

                const now = new Date().toISOString();
                this.healthStatus = {
                    mode: 'DB_SAFE_MODE',
                    isSafeMode: true,
                    readOnly: true,
                    storageStatus: 'VOLATILE_STORAGE',
                    engine: 'json-safe-mode',
                    dbPath,
                    schemaVersion: migResult.status.currentVersion,
                    backupPath: migResult.status.backupDir || outcome.health.backupPath,
                    ...getDatabaseEngineMetadata('json-safe-mode', 'VOLATILE_STORAGE'),
                    errorCategory: 'OTHER_ERROR',
                    errorCode: migResult.status.errorCode || 'SQLITE_MIGRATION_FAILED',
                    errorMessage: migResult.status.errorMessage || 'Database schema migration failed.',
                    userNotice:
                        'Ошибка проверки или обновления схемы БД. Исходная база и резервная копия сохранены; активирован режим DB_SAFE_MODE (запись заблокирована).',
                    timestamp: now,
                    lastRecovery: {
                        timestamp: now,
                        reason: migResult.status.errorMessage || 'Migration failed',
                        quarantined: false,
                        backupDir: migResult.status.backupDir
                    },
                    migration: migResult.status
                };
            }
        } else {
            const safeDb = new JSONDatabase(dbPath, { inMemoryOnly: true });
            this.db = safeDb;
            this.bootstrapSafeModeTables(safeDb);
            safeDb.enableSafeModeWriteLock();
        }

        return this.healthStatus;
    }

    static init(options?: { strictIsolatedProfileDir?: string }) {
        let dbPath = '';
        let DatabaseClass: any;
        const strictProfileDir = options?.strictIsolatedProfileDir
            ? path.resolve(options.strictIsolatedProfileDir)
            : '';

        try {
            const CandidateClass = require('better-sqlite3');
            const probe = new CandidateClass(':memory:');
            probe.close();
            DatabaseClass = CandidateClass;
        } catch (err: any) {
            DatabaseClass = undefined;
            console.warn('[DatabaseService] Native better-sqlite3 binding unavailable:', err?.message || err);
        }

        const isTestEnv = Boolean(process.env.NODE_ENV === 'test' || process.env.VITEST);

        try {
            if (strictProfileDir) {
                const dbDir = path.join(strictProfileDir, 'database');
                fs.mkdirSync(dbDir, { recursive: true });
                dbPath = path.join(dbDir, 'arc.db');
                this.initWithConfig({
                    dbPath,
                    backupRootDir: path.join(strictProfileDir, 'backups'),
                    DatabaseClass,
                    isTestEnv: false,
                    isPackaged: Boolean(app?.isPackaged),
                    allowDevJsonFallback: !app?.isPackaged
                });
                console.log(`[DatabaseService] Initialized strict isolated DB at`, dbPath);
                return;
            }
            if (isTestEnv) {
                this.initWithConfig({
                    dbPath: ':memory:',
                    DatabaseClass,
                    isTestEnv: true
                });
            } else {
                const userDataPath = app ? app.getPath('userData') : '';
                if (!userDataPath) {
                    throw new Error('Electron app userData path not available');
                }
                if (!fs.existsSync(userDataPath)) {
                    fs.mkdirSync(userDataPath, { recursive: true });
                }
                const dbDir = path.join(userDataPath, 'database');
                if (!fs.existsSync(dbDir)) {
                    fs.mkdirSync(dbDir, { recursive: true });
                }
                const backupRootDir = path.join(userDataPath, 'backups');
                const nestedDb = path.join(dbDir, 'arc.db');
                const rootDb = path.join(userDataPath, 'arc.db');
                if (fs.existsSync(rootDb) && !fs.existsSync(nestedDb)) {
                    try {
                        fs.renameSync(rootDb, nestedDb);
                        if (fs.existsSync(`${rootDb}-wal`)) fs.renameSync(`${rootDb}-wal`, `${nestedDb}-wal`);
                        if (fs.existsSync(`${rootDb}-shm`)) fs.renameSync(`${rootDb}-shm`, `${nestedDb}-shm`);
                    } catch {
                        // migration fallback
                    }
                }
                dbPath = fs.existsSync(nestedDb) ? nestedDb : (fs.existsSync(rootDb) ? rootDb : nestedDb);
                const isPackaged = Boolean(app?.isPackaged);
                this.initWithConfig({
                    dbPath,
                    backupRootDir,
                    DatabaseClass,
                    isTestEnv: false,
                    isPackaged,
                    allowDevJsonFallback: !isPackaged
                });
            }
        } catch (e: any) {
            if (strictProfileDir) {
                throw new Error(`TARGET_ISOLATION_DB_FAILED: ${e?.message || String(e)}`);
            }
            console.warn('[DatabaseService] Could not open db at userData, entering safe fallback setup:', e);
            dbPath = isTestEnv ? ':memory:' : path.join(process.cwd(), 'arc.db');
            if (isTestEnv) {
                this.initWithConfig({ dbPath: ':memory:', DatabaseClass, isTestEnv: true });
            } else {
                const safeDb = new JSONDatabase(dbPath, { inMemoryOnly: true });
                this.db = safeDb;
                this.healthStatus = {
                    mode: 'DB_SAFE_MODE',
                    isSafeMode: true,
                    readOnly: true,
                    storageStatus: 'VOLATILE_STORAGE',
                    engine: 'json-safe-mode',
                    dbPath,
                    ...getDatabaseEngineMetadata('json-safe-mode', 'VOLATILE_STORAGE'),
                    errorCategory: 'OTHER_ERROR',
                    errorCode: e?.code || 'USERDATA_UNAVAILABLE',
                    errorMessage: e?.message || String(e),
                    userNotice:
                        'Директория данных недоступна. Активирован защищённый диагностический режим DB_SAFE_MODE (запись заблокирована).',
                    timestamp: new Date().toISOString()
                };
                this.bootstrapSafeModeTables(safeDb);
                safeDb.enableSafeModeWriteLock();
            }
        }

        console.log(
            `[DatabaseService] Initialized (mode=${this.healthStatus.mode}, storage=${this.healthStatus.storageStatus}) at`,
            dbPath || this.healthStatus.dbPath
        );
    }

    static close() {
        try {
            if (this.db && typeof this.db.close === 'function') {
                this.db.close();
                this.db = null;
                console.log('[DatabaseService] SQLite Database connection successfully closed.');
            }
        } catch (e) {
            console.warn('[DatabaseService] Error closing database connection:', e);
        }
    }

    private static bootstrapSafeModeTables(safeDb: JSONDatabase) {
        safeDb.exec(CORE_EMPTY_SCHEMA_DDL);
    }

    private static initTables(options?: Partial<MigrationRunnerOptions>) {
        if (!this.db) return;
        const dbPath = options?.dbPath ?? this.healthStatus?.dbPath ?? '';
        const migResult = runDatabaseMigrations(this.db, {
            dbPath,
            backupRootDir: options?.backupRootDir,
            DatabaseClass: options?.DatabaseClass,
            migrations: options?.migrations,
            beforeMigrationStep: options?.beforeMigrationStep,
            backupHooks: options?.backupHooks
        });
        if (this.healthStatus && migResult.status) {
            this.healthStatus.schemaVersion = migResult.status.currentVersion;
            this.healthStatus.migration = migResult.status;
        }
        if (!migResult.ok) {
            console.error('[DatabaseService] Migration failed during initTables:', migResult.status);
        }
    }
}
