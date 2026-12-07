export type PlainSerializer = <T>(v: T) => T;

export const plain: PlainSerializer = <T>(v: T): T => {
  if (!v || typeof v !== 'object') return v;
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return v;
  }
};
