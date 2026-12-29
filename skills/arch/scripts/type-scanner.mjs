import { countLineAt, findMatchingBrace } from './lexer.mjs';
import { LIMITS, SEVERITY } from './rules.mjs';

const SMALL_PORT_RULE = 'small-port-interface';

const PY_ALLOWED_BASES = new Set(['Exception', 'BaseException', 'Protocol', 'TypedDict', 'NamedTuple', 'Enum', 'IntEnum', 'StrEnum', 'Flag', 'ABC', 'Generic', 'BaseModel']);
const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'throw', 'typeof', 'delete', 'new', 'await']);

function findJsClasses({ relFile, commentFree, codeOnly, addFinding }) {
  for (const match of codeOnly.matchAll(/\bclass\s+([A-Za-z_$]\w*)(?:\s*<[^>{]*>)?(?:\s+extends\s+([A-Za-z_$][\w.]*))?[^{]*\{/g)) {
    const [, className, baseName] = match;
    const line = countLineAt(codeOnly, match.index);
    const isError = /Error$/.test(className) || Boolean(baseName && /Error$/.test(baseName));
    if (baseName && !isError) addFinding('no-class-inheritance', line, SEVERITY.GATE, `Class \`${className}\` extends \`${baseName}\`: use function composition or Strategy injection.`);
    if (isError) continue;
    const openBrace = match.index + match[0].lastIndexOf('{');
    const body = codeOnly.slice(openBrace + 1, findMatchingBrace(codeOnly, openBrace));
    const rawBody = commentFree.slice(openBrace + 1, findMatchingBrace(commentFree, openBrace));
    if (/\.svelte\.[jt]s$/.test(relFile) && /\$state\b|\$derived\b/.test(rawBody)) continue;
    const methods = [...body.matchAll(/^[ \t]+(?:(static)\s+)?(?:(?:public|private|protected|async|readonly|get|set)\s+)*([A-Za-z_$]\w*)\s*(?:<[^>{}()]*>)?\s*\(/gm)]
      .filter((m) => m[2] !== 'constructor' && !CONTROL_WORDS.has(m[2]));
    const allStatic = methods.length > 0 && methods.every((m) => Boolean(m[1]));
    if (methods.length <= 1 || allStatic) addFinding('no-stateless-class', line, SEVERITY.GATE, `Class \`${className}\` has ${allStatic ? 'only static methods' : `${methods.length} method`}: replace with a function or \`create${className}(ports)\` factory.`);
  }
}

function countJsPortMethods(body) {
  return body.split('\n').filter((l) => /^[ \t]*(?:readonly\s+)?[A-Za-z_$]\w*\s*(?:<[^>]*>)?\s*(?:\([^)]*\)\s*:|\??\s*:\s*\([^)]*\)\s*=>)/.test(l)).length;
}

function findJsInterfaces({ commentFree, addFinding }) {
  for (const match of commentFree.matchAll(/\binterface\s+([A-Za-z_$]\w*)(?:\s*<[^>{]*>)?(?:\s+extends\s+[^{]+)?\s*\{/g)) {
    const line = countLineAt(commentFree, match.index);
    addFinding('no-interface', line, SEVERITY.GATE, `Interface \`${match[1]}\` is forbidden: use a \`type\` alias with generics and/or union types.`);
    const openBrace = match.index + match[0].lastIndexOf('{');
    const body = commentFree.slice(openBrace + 1, findMatchingBrace(commentFree, openBrace));
    const count = countJsPortMethods(body);
    if (count >= LIMITS.portReviewMethods) addFinding(SMALL_PORT_RULE, line, count > LIMITS.portGateMethods ? SEVERITY.GATE : SEVERITY.REVIEW, `Port \`${match[1]}\` declares ${count} methods: segregate into single-function port types or 1–3 method \`type\` records.`);
  }
  for (const match of commentFree.matchAll(/\btype\s+([A-Za-z_$]\w*)(?:\s*<[^>=]*>)?\s*=\s*\{/g)) {
    const openBrace = match.index + match[0].lastIndexOf('{');
    const body = commentFree.slice(openBrace + 1, findMatchingBrace(commentFree, openBrace));
    const count = countJsPortMethods(body);
    if (count >= LIMITS.portReviewMethods) addFinding(SMALL_PORT_RULE, countLineAt(commentFree, match.index), count > LIMITS.portGateMethods ? SEVERITY.GATE : SEVERITY.REVIEW, `Port type \`${match[1]}\` declares ${count} methods: segregate into single-function port types or 1–3 method \`type\` records.`);
  }
}

function findGoInterfaces({ codeOnly, addFinding }) {
  for (const match of codeOnly.matchAll(/\btype\s+([A-Za-z_]\w*)\s+interface\s*\{/g)) {
    const openBrace = match.index + match[0].lastIndexOf('{');
    const body = codeOnly.slice(openBrace + 1, findMatchingBrace(codeOnly, openBrace));
    const count = body.split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && l.includes('(')).length;
    if (count >= LIMITS.portReviewMethods) addFinding(SMALL_PORT_RULE, countLineAt(codeOnly, match.index), count > LIMITS.portGateMethods ? SEVERITY.GATE : SEVERITY.REVIEW, `Interface \`${match[1]}\` has ${count} methods: prefer 1–3 method consumer-owned interfaces or function types.`);
  }
}

function countPythonClassMethods(lines, startIdx, baseIndent) {
  const methods = [];
  let staticCount = 0;
  for (let sub = startIdx + 1; sub < lines.length; sub++) {
    if (!lines[sub].trim()) continue;
    if (lines[sub].match(/^[ \t]*/)[0].length <= baseIndent) break;
    const defMatch = /^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(lines[sub]);
    if (defMatch && !/^__.*__$/.test(defMatch[1])) methods.push(defMatch[1]);
    if (defMatch && sub > startIdx + 1 && /^[ \t]*@staticmethod\b/.test(lines[sub - 1])) staticCount++;
  }
  return { methods, staticCount };
}

function findPyClasses({ commentFree, addFinding }) {
  const lines = commentFree.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const match = /^([ \t]*)class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?\s*:/.exec(lines[idx]);
    if (!match) continue;
    const [, indentStr, className, rawBases = ''] = match;
    const hasDataclass = idx > 0 && /^[ \t]*@dataclass\b/.test(lines[idx - 1]);
    const bases = rawBases.split(',').map((b) => b.trim().replace(/\[.*\]$/, '').split('.').pop()).filter(Boolean);
    const isError = /Error$|Exception$/.test(className) || bases.some((b) => /Error$|Exception$/.test(b));
    const concrete = bases.filter((b) => !PY_ALLOWED_BASES.has(b) && !/Error$|Exception$/.test(b));
    if (concrete.length && !isError) addFinding('no-class-inheritance', idx + 1, SEVERITY.GATE, `Class \`${className}\` inherits from \`${concrete.join(', ')}\`: prefer function composition or Protocol.`);
    const isRecordOrProtocol = hasDataclass || isError || bases.some((b) => PY_ALLOWED_BASES.has(b));
    const { methods, staticCount } = countPythonClassMethods(lines, idx, indentStr.length);
    if (bases.includes('Protocol') && methods.length >= LIMITS.portReviewMethods) {
      addFinding(SMALL_PORT_RULE, idx + 1, methods.length > LIMITS.portGateMethods ? SEVERITY.GATE : SEVERITY.REVIEW, `Protocol \`${className}\` has ${methods.length} methods: segregate into smaller consumer protocols or Callable types.`);
    } else if (!isRecordOrProtocol && (methods.length <= 1 || (methods.length > 0 && staticCount === methods.length))) {
      addFinding('no-stateless-class', idx + 1, SEVERITY.GATE, `Class \`${className}\` has ${methods.length} public method(s): replace with a function or closure factory.`);
    }
  }
}

const runJsTypes = (ctx) => { findJsClasses(ctx); findJsInterfaces(ctx); };
const TYPE_SCANNERS = { js: runJsTypes, svelte: runJsTypes, go: findGoInterfaces, py: findPyClasses };

export function findTypeFindings(language, context) {
  TYPE_SCANNERS[language]?.(context);
}
