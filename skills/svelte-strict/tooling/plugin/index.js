import { runesRules } from './runes-rules.js';
import { stateRules } from './state-rules.js';
import { kitRules, typingRules } from './kit-rules.js';
import { shadcnRules } from './shadcn-rules.js';
import { checklist } from './checklist.js';

export const rules = { ...runesRules, ...stateRules, ...kitRules, ...typingRules, ...shadcnRules };
export { checklist };

export default { meta: { name: 'eslint-plugin-svelte-strict' }, rules };
