import fs from 'fs';
import path from 'path';
import {
    DatabaseSafeModeError,
    isReadOnlySql,
    type StoragePersistenceStatus
} from './database-recovery.util';
import { JSONStatement } from './database-json-statement';

export class JSONDatabase {
    public readonly isJsonDatabase = true;
    public readonly supportsTransactions = false;
    public readonly supportsRollback = false;
    private data: { [table: string]: any[] } = {};
    private dbFilePath: string;
    private inMemoryOnly: boolean;
    private isTestStorage: boolean;
    private safeModeWriteLocked: boolean = false;
    private userVersion: number = 0;

    constructor(
        dbFilePath: string,
        options?: { inMemoryOnly?: boolean; safeModeReadOnly?: boolean; isTestMode?: boolean }
    ) {
        this.dbFilePath = dbFilePath.replace(/\.db$/, '_fallback.json');
        this.inMemoryOnly = Boolean(options?.inMemoryOnly || options?.safeModeReadOnly);
        this.isTestStorage = Boolean(options?.isTestMode);
        if (!this.inMemoryOnly) {
            this.load();
        }
        if (options?.safeModeReadOnly) {
            this.safeModeWriteLocked = true;
        }
    }

    public getDbFilePath(): string {
        return this.dbFilePath;
    }

    public isInMemoryOnly(): boolean {
        return this.inMemoryOnly;
    }

    public getSnapshotData(): Record<string, any[]> {
        return JSON.parse(JSON.stringify(this.data));
    }

    public enableSafeModeWriteLock() {
        this.safeModeWriteLocked = true;
        this.inMemoryOnly = true;
    }

    public isSafeModeWriteLocked(): boolean {
        return this.safeModeWriteLocked;
    }

    public getStorageStatus(): StoragePersistenceStatus {
        if (this.inMemoryOnly || this.safeModeWriteLocked) {
            return 'VOLATILE_STORAGE';
        }
        return this.isTestStorage ? 'TEST_EPHEMERAL' : 'PERSISTENT_JSON_DEGRADED';
    }

    private load() {
        if (this.inMemoryOnly) return;
        try {
            if (fs.existsSync(this.dbFilePath)) {
                const content = fs.readFileSync(this.dbFilePath, 'utf8');
                this.data = JSON.parse(content);
                if (Array.isArray(this.data.schema_migrations)) {
                    const appliedVersions = this.data.schema_migrations
                        .filter((r) => String(r?.status || '').toUpperCase() === 'APPLIED')
                        .map((r) => Number(r?.version || 0))
                        .filter((v) => Number.isInteger(v) && v > 0);
                    this.userVersion = appliedVersions.length > 0 ? Math.max(...appliedVersions) : 0;
                }
            }
        } catch (e) {
            console.error('[FallbackDB] Failed to load JSON database file:', e);
            this.data = {};
            this.userVersion = 0;
        }
    }

    private save() {
        if (this.inMemoryOnly) return;
        const tmpPath = `${this.dbFilePath}.tmp-${process.pid}`;
        try {
            const dir = path.dirname(this.dbFilePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
            fs.renameSync(tmpPath, this.dbFilePath);
        } catch (e) {
            try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch { /* ignore */ }
            console.error('[FallbackDB] Failed to save JSON database file:', e);
        }
    }

    public pragma(sql: string, options?: { simple?: boolean }) {
        const pragmaSql = /^\s*PRAGMA\b/i.test(sql) ? sql : `PRAGMA ${sql}`;
        if (this.safeModeWriteLocked && !isReadOnlySql(pragmaSql)) {
            throw new DatabaseSafeModeError(pragmaSql);
        }
        const setVersionMatch = sql.match(/user_version\s*=\s*(\d+)/i);
        if (setVersionMatch) {
            this.userVersion = parseInt(setVersionMatch[1], 10);
            return [];
        }
        if (/\buser_version\b/i.test(sql)) {
            return options?.simple ? this.userVersion : [{ user_version: this.userVersion }];
        }
        return [];
    }

    public exec(sql: string) {
        if (this.safeModeWriteLocked && !isReadOnlySql(sql)) {
            throw new DatabaseSafeModeError(sql);
        }
        const cleanSql = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
        const commands = cleanSql.split(';').map(cmd => cmd.trim()).filter(Boolean);

        for (const cmd of commands) {
            const uvSet = cmd.match(/^PRAGMA\s+user_version\s*=\s*(\d+)$/i);
            if (uvSet) {
                this.userVersion = parseInt(uvSet[1], 10);
                continue;
            }
            if (cmd.toUpperCase().startsWith('CREATE TABLE')) {
                const match = cmd.match(/CREATE TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)/i);
                if (match) {
                    const tableName = match[1];
                    if (!this.data[tableName]) {
                        this.data[tableName] = [];
                    }
                }
            } else if (cmd.toUpperCase().startsWith('ALTER TABLE')) {
                const match = cmd.match(/ALTER TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+COLUMN\s+([a-zA-Z0-9_]+)/i);
                if (match) {
                    const tableName = match[1];
                    const columnName = match[2];
                    if (this.data[tableName]) {
                        for (const row of this.data[tableName]) {
                            if (row[columnName] === undefined) {
                                row[columnName] = null;
                            }
                        }
                    }
                }
            }
        }
        this.save();
        return this;
    }

    public prepare(sql: string) {
        return new JSONStatement(
            sql,
            this.data,
            () => this.save(),
            () => this.safeModeWriteLocked
        );
    }

    public transaction<T extends (...args: any[]) => any>(fn: T): T {
        return ((...args: any[]) => {
            if (this.safeModeWriteLocked) {
                throw new DatabaseSafeModeError('TRANSACTION');
            }
            return fn(...args);
        }) as unknown as T;
    }
}
