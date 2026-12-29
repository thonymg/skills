import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_CONST } from './svelte-ast.js';

const barrelCache = new Map();

export function getBarrelKind(uiDir, folder) {
  const key = `${uiDir}/${folder}`;
  if (!barrelCache.has(key)) {
    let kind = null;
    for (const f of ['index.ts', 'index.js']) {
      const p = path.join(uiDir, folder, f);
      if (fs.existsSync(p)) {
        kind = /\bRoot\b/.test(fs.readFileSync(p, PLUGIN_CONST.ENCODING_UTF8)) ? 'multi' : 'single';
        break;
      }
    }
    barrelCache.set(key, kind);
  }
  return barrelCache.get(key);
}

export function buildRule(docs, messages, create) {
  return { meta: { type: 'problem', docs, messages, schema: [] }, create };
}
