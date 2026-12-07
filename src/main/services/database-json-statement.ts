import {
    DatabaseSafeModeError,
    isReadOnlySql,
    type StoragePersistenceStatus
} from './database-recovery.util';
import { evaluateJsonWhere } from './database-json-where.helper';

// Graceful, Zero-Dependency JSON Database Fallback to mimic better-sqlite3's Statement API
export class JSONStatement {
    private sql: string;
    private data: { [table: string]: any[] };
    private saveCallback: () => void;
    private isWriteLocked?: () => boolean;

    constructor(
        sql: string,
        data: { [table: string]: any[] },
        saveCallback: () => void,
        isWriteLocked?: () => boolean
    ) {
        this.sql = sql.trim();
        this.data = data;
        this.saveCallback = saveCallback;
        this.isWriteLocked = isWriteLocked;
    }

    public run(...args: any[]): { changes: number; lastInsertRowid: number | string; storageStatus?: StoragePersistenceStatus } {
        if (this.isWriteLocked && this.isWriteLocked()) {
            throw new DatabaseSafeModeError(this.sql);
        }
        const sqlUpper = this.sql.toUpperCase();
        let changes = 0;
        let lastInsertRowid: number | string = 0;
        const params = args.flat();

        try {
            if (sqlUpper.startsWith('INSERT')) {
                const match = this.sql.match(/INSERT\s+(?:OR\s+[A-Z]+\s+)?INTO\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
                if (match) {
                    const tableName = match[1];
                    const cols = match[2].split(',').map(c => c.trim());

                    if (!this.data[tableName]) {
                        this.data[tableName] = [];
                    }

                    const newRow: any = {};
                    cols.forEach((col, index) => {
                        const paramVal = params[index];
                        newRow[col] = paramVal !== undefined ? paramVal : null;
                    });

                    // Ensure timestamps if not provided
                    if (!newRow.created_at) newRow.created_at = new Date().toISOString();
                    if (!newRow.updated_at) newRow.updated_at = new Date().toISOString();
                    if (newRow.is_pinned === undefined) newRow.is_pinned = 0;
                    if (newRow.is_archived === undefined) newRow.is_archived = 0;
                    if (newRow.is_deleted === undefined) newRow.is_deleted = 0;
                    if (newRow.deleted_at === undefined) newRow.deleted_at = null;
                    if (newRow.message_count === undefined) newRow.message_count = 0;

                    const idIndex = cols.findIndex(c => c.toLowerCase() === 'id');
                    const hasId = idIndex !== -1 && newRow[cols[idIndex]] !== null && newRow[cols[idIndex]] !== undefined;
                    const idVal = hasId ? newRow[cols[idIndex]] : (Date.now() + Math.floor(Math.random() * 1000));
                    newRow.id = idVal;

                    if (hasId && (sqlUpper.includes('REPLACE') || sqlUpper.includes('INSERT OR REPLACE') || sqlUpper.includes('ON CONFLICT'))) {
                        const existingIndex = this.data[tableName].findIndex(row => row.id === idVal);
                        if (existingIndex !== -1) {
                            const existingRow = this.data[tableName][existingIndex];
                            const mergedRow = { ...existingRow, ...newRow };
                            if (sqlUpper.includes('MAX(EXCLUDED.UPDATED_AT, ARC_TASKS.UPDATED_AT)')) {
                                mergedRow.updated_at = Math.max(
                                    Number(newRow.updated_at) || 0,
                                    Number(existingRow.updated_at) || 0
                                );
                            }
                            this.data[tableName][existingIndex] = mergedRow;
                            lastInsertRowid = idVal;
                            changes = 1;
                        } else {
                            this.data[tableName].push(newRow);
                            lastInsertRowid = idVal;
                            changes = 1;
                        }
                    } else {
                        this.data[tableName].push(newRow);
                        lastInsertRowid = idVal;
                        changes = 1;
                    }
                }
            } else if (sqlUpper.startsWith('UPDATE')) {
                const match = this.sql.match(/UPDATE\s+([a-zA-Z0-9_]+)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i);
                if (match) {
                    const tableName = match[1];
                    const setClause = match[2];
                    const whereClause = match[3];

                    if (this.data[tableName]) {
                        const setAssignments: string[] = [];
                        let curAssign = '';
                        let parenDepth = 0;
                        let quoteChar: string | null = null;
                        for (let i = 0; i < setClause.length; i++) {
                            const ch = setClause[i];
                            if (quoteChar) {
                                curAssign += ch;
                                if (ch === quoteChar && setClause[i - 1] !== '\\') quoteChar = null;
                            } else if (ch === "'" || ch === '"') {
                                quoteChar = ch;
                                curAssign += ch;
                            } else if (ch === '(') {
                                parenDepth++;
                                curAssign += ch;
                            } else if (ch === ')') {
                                parenDepth = Math.max(0, parenDepth - 1);
                                curAssign += ch;
                            } else if (ch === ',' && parenDepth === 0) {
                                if (curAssign.trim()) setAssignments.push(curAssign.trim());
                                curAssign = '';
                            } else {
                                curAssign += ch;
                            }
                        }
                        if (curAssign.trim()) setAssignments.push(curAssign.trim());

                        const setParamCount = (setClause.match(/\?/g) || []).length;
                        const rowsToUpdate = this.data[tableName].filter(row => {
                            if (!whereClause) return true;
                            return this.evaluateWhere(whereClause, row, params, setParamCount);
                        });

                        rowsToUpdate.forEach(row => {
                            let tempParamIdx = 0;
                            setAssignments.forEach(assignment => {
                                const eqIdx = assignment.indexOf('=');
                                if (eqIdx > 0) {
                                    const colName = assignment.slice(0, eqIdx).trim();
                                    const valExpr = assignment.slice(eqIdx + 1).trim();
                                    const coalesceMatch = valExpr.match(/^COALESCE\s*\(\s*([a-zA-Z0-9_]+)\s*,\s*([^)]+?)\s*\)$/i);
                                    if (valExpr === '?') {
                                        row[colName] = params[tempParamIdx++];
                                    } else if (coalesceMatch) {
                                        const srcCol = coalesceMatch[1];
                                        const rawFallback = coalesceMatch[2].trim();
                                        let fallbackVal: any = rawFallback;
                                        if ((rawFallback.startsWith("'") && rawFallback.endsWith("'")) || (rawFallback.startsWith('"') && rawFallback.endsWith('"'))) {
                                            fallbackVal = rawFallback.slice(1, -1);
                                        } else if (!isNaN(Number(rawFallback))) {
                                            fallbackVal = Number(rawFallback);
                                        }
                                        row[colName] = row[srcCol] !== undefined && row[srcCol] !== null ? row[srcCol] : fallbackVal;
                                    } else if (valExpr.toUpperCase() === 'CURRENT_TIMESTAMP') {
                                        row[colName] = new Date().toISOString();
                                    } else if (valExpr.includes('+') || valExpr.includes('-')) {
                                        // e.g. message_count = message_count + 1
                                        const mathMatch = valExpr.match(/([a-zA-Z0-9_]+)\s*(\+|\-)\s*(\d+)/);
                                        if (mathMatch) {
                                            const baseCol = mathMatch[1];
                                            const op = mathMatch[2];
                                            const amount = parseInt(mathMatch[3], 10);
                                            const currentVal = Number(row[baseCol] || 0);
                                            row[colName] = op === '+' ? currentVal + amount : Math.max(0, currentVal - amount);
                                        }
                                    } else if ((valExpr.startsWith("'") && valExpr.endsWith("'")) || (valExpr.startsWith('"') && valExpr.endsWith('"'))) {
                                        row[colName] = valExpr.slice(1, -1);
                                    } else if (!isNaN(Number(valExpr))) {
                                        row[colName] = Number(valExpr);
                                    } else {
                                        row[colName] = valExpr;
                                    }
                                }
                            });
                            changes++;
                        });
                    }
                }
            } else if (sqlUpper.startsWith('DELETE')) {
                const match = this.sql.match(/DELETE\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+WHERE\s+([\s\S]+))?$/i);
                if (match) {
                    const tableName = match[1];
                    const whereClause = match[2];

                    if (this.data[tableName]) {
                        const originalLen = this.data[tableName].length;
                        this.data[tableName] = this.data[tableName].filter(row => {
                            if (!whereClause) return false;
                            return !this.evaluateWhere(whereClause, row, params, 0);
                        });
                        changes = originalLen - this.data[tableName].length;
                    }
                }
            }
            this.saveCallback();
        } catch (e) {
            console.error('[FallbackDB] Error executing Statement.run:', e);
        }

        return { changes, lastInsertRowid };
    }

    public get(...args: any[]): any {
        if (this.isWriteLocked && this.isWriteLocked() && !isReadOnlySql(this.sql)) {
            throw new DatabaseSafeModeError(this.sql);
        }
        const rows = this.all(...args);
        return rows.length > 0 ? rows[0] : undefined;
    }

    public all(...args: any[]): any[] {
        if (this.isWriteLocked && this.isWriteLocked() && !isReadOnlySql(this.sql)) {
            throw new DatabaseSafeModeError(this.sql);
        }
        const params = args.flat();

        try {
            const pragmaMatch = this.sql.match(/PRAGMA\s+table_info\s*\(\s*([a-zA-Z0-9_]+)\s*\)/i);
            if (pragmaMatch) {
                const tbl = pragmaMatch[1];
                const sample = this.data[tbl] && this.data[tbl][0];
                if (sample) {
                    return Object.keys(sample).map((name, cid) => ({ cid, name, type: 'TEXT', notnull: 0, dflt_value: null, pk: name === 'id' ? 1 : 0 }));
                }
                return [];
            }

            if (this.sql.includes('sqlite_master')) {
                const matchName = this.sql.match(/name\s*=\s*['"]([a-zA-Z0-9_]+)['"]/i) || (params[0] && { 1: params[0] });
                if (matchName) {
                    const tbl = matchName[1];
                    if (this.data[tbl]) {
                        return [{ name: tbl, sql: `CREATE TABLE ${tbl} (id TEXT PRIMARY KEY, ROLLED_BACK)` }];
                    }
                    return [];
                }
                return Object.keys(this.data)
                    .filter((k) => !k.startsWith('sqlite_'))
                    .map((name) => ({ name, sql: `CREATE TABLE ${name} (id TEXT PRIMARY KEY, ROLLED_BACK)` }));
            }

            const match = this.sql.match(/SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+([0-9?]+)(?:\s+OFFSET\s+([0-9?]+))?)?$/i);
            if (match) {
                const selectClause = match[1].trim();
                const tableName = match[2].trim();
                const whereClause = match[3];
                const orderByClause = match[4];
                const limitClause = match[5];
                const offsetClause = match[6];

                let rows = this.data[tableName] || [];

                if (whereClause) {
                    rows = rows.filter(row => this.evaluateWhere(whereClause, row, params, 0));
                }

                if (/COUNT\s*\(\s*\*\s*\)/i.test(selectClause)) {
                    const aggRow: Record<string, any> = {};
                    const countAlias = selectClause.match(/COUNT\s*\(\s*\*\s*\)\s+as\s+([a-zA-Z0-9_]+)/i)?.[1] || 'COUNT(*)';
                    aggRow[countAlias] = rows.length;
                    const sumMatch = selectClause.match(/SUM\s*\(\s*([a-zA-Z0-9_]+)\s*\)(?:\s*,\s*0\s*\))?\s+as\s+([a-zA-Z0-9_]+)/i);
                    if (sumMatch) {
                        const sumCol = sumMatch[1];
                        const sumAlias = sumMatch[2];
                        aggRow[sumAlias] = rows.reduce((acc, r) => acc + (Number(r[sumCol]) || 0), 0);
                    }
                    const minMatch = selectClause.match(/MIN\s*\(\s*([a-zA-Z0-9_]+)\s*\)\s+as\s+([a-zA-Z0-9_]+)/i);
                    if (minMatch) {
                        const minCol = minMatch[1];
                        const minAlias = minMatch[2];
                        aggRow[minAlias] = rows.length > 0
                            ? rows.reduce((min, r) => (r[minCol] !== null && r[minCol] !== undefined && r[minCol] < min ? r[minCol] : min), rows[0][minCol])
                            : null;
                    }
                    return [aggRow];
                }

                let resultRows = rows.map(r => ({ ...r }));

                if (orderByClause) {
                    const orderParts = orderByClause.split(',').map(o => o.trim());
                    resultRows.sort((a, b) => {
                        for (const part of orderParts) {
                            const [col, direction] = part.split(/\s+/);
                            const isDesc = direction && direction.toUpperCase() === 'DESC';
                            const valA = a[col];
                            const valB = b[col];

                            if (valA === valB) continue;
                            if (valA === undefined || valA === null) return 1;
                            if (valB === undefined || valB === null) return -1;

                            if (col === 'updated_at' || col === 'created_at' || col === 'deleted_at') {
                                const timeA = new Date(valA).getTime();
                                const timeB = new Date(valB).getTime();
                                if (!isNaN(timeA) && !isNaN(timeB)) {
                                    return isDesc ? timeB - timeA : timeA - timeB;
                                }
                            }

                            if (typeof valA === 'number' && typeof valB === 'number') {
                                return isDesc ? valB - valA : valA - valB;
                            }
                            const strA = String(valA);
                            const strB = String(valB);
                            return isDesc ? strB.localeCompare(strA) : strA.localeCompare(strB);
                        }
                        return 0;
                    });
                }

                let offsetVal = 0;
                if (offsetClause) {
                    offsetVal = parseInt(offsetClause, 10);
                    if (isNaN(offsetVal)) {
                        offsetVal = params[params.length - 1] || 0;
                    }
                }

                if (limitClause) {
                    let limitVal = parseInt(limitClause, 10);
                    if (isNaN(limitVal)) {
                        limitVal = offsetClause ? params[params.length - 2] : params[params.length - 1];
                    }
                    if (typeof limitVal === 'number' && !isNaN(limitVal)) {
                        resultRows = resultRows.slice(offsetVal, offsetVal + limitVal);
                    }
                } else if (offsetVal > 0) {
                    resultRows = resultRows.slice(offsetVal);
                }

                return resultRows;
            }
        } catch (e) {
            console.error('[FallbackDB] Error executing Statement.all:', e);
        }

        return [];
    }

    private evaluateWhere(whereClause: string, row: any, params: any[], paramOffset: number): boolean {
        return evaluateJsonWhere(whereClause, row, params, paramOffset);
    }
}
