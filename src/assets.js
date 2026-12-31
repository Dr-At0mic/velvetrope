import { readFileSync } from 'node:fs';

/** The packaged program carries its files inside itself; from source they sit next to this one. */
let sea = null;
try { sea = process.getBuiltinModule('node:sea'); } catch { /* Not built in. */ }
export const packaged = Boolean(sea?.isSea());
export const asset = (name) => (packaged ? sea.getAsset(name, 'utf8') : readFileSync(new URL(name, import.meta.url), 'utf8'));
