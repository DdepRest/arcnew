export function evaluateJsonWhere(
    whereClause: string,
    row: any,
    params: any[],
    paramOffset: number
): boolean {
    let formattedWhere = whereClause;
    let paramIdx = paramOffset;

    formattedWhere = formattedWhere.replace(/\?/g, () => {
        const val = params[paramIdx++];
        if (val === undefined || val === null) return 'null';
        if (typeof val === 'string') return `'${val.replace(/'/g, "''")}'`;
        return String(val);
    });

    try {
        const parts = formattedWhere.split(/\s+AND\s+/i);
        for (const part of parts) {
            const condition = part.trim();

            if (condition === '1=1' || condition === '1 = 1') {
                continue;
            }
            if (condition === '1=0' || condition === '1 = 0') {
                return false;
            }

            if (condition.toUpperCase().includes('IS NULL')) {
                const col = condition.replace(/IS\s+NULL/i, '').trim();
                if (row[col] !== null && row[col] !== undefined) return false;
                continue;
            }

            if (condition.toUpperCase().includes('IS NOT NULL')) {
                const col = condition.replace(/IS\s+NOT\s+NULL/i, '').trim();
                if (row[col] === null || row[col] === undefined) return false;
                continue;
            }

            const opMatch = condition.match(/^([a-zA-Z0-9_]+)\s*(=|!=|<>|<|>|LIKE)\s*([\s\S]+)$/i);
            if (opMatch) {
                const col = opMatch[1];
                const op = opMatch[2];
                let valStr = opMatch[3].trim();

                if ((valStr.startsWith("'") && valStr.endsWith("'")) || (valStr.startsWith('"') && valStr.endsWith('"'))) {
                    valStr = valStr.substring(1, valStr.length - 1);
                }

                const rowVal = row[col];

                if (op === '=') {
                    if (String(rowVal) !== String(valStr)) return false;
                } else if (op === '!=' || op === '<>') {
                    if (String(rowVal) === String(valStr)) return false;
                } else if (op === '<') {
                    if (Number(rowVal) >= Number(valStr)) return false;
                } else if (op === '>') {
                    if (Number(rowVal) <= Number(valStr)) return false;
                } else if (op.toUpperCase() === 'LIKE') {
                    const regexStr = valStr.replace(/%/g, '.*');
                    const regex = new RegExp(`^${regexStr}$`, 'i');
                    if (!regex.test(String(rowVal))) return false;
                }
            }
        }
        return true;
    } catch (e) {
        return false;
    }
}
