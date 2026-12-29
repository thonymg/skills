import { LINTABLE, buildConfig, checklist, isRuleActive, isVersionSatisfied, strictRules } from './engine-config.mjs';
import { listCompileFindings, listServerReachable, listSourceFiles, processSourceAnalysis } from './engine-adapter.mjs';

export {
  LINTABLE, buildConfig, checklist, strictRules,
  isVersionSatisfied as satisfies,
  isRuleActive as ruleActive,
  listCompileFindings as compileFindings,
  processSourceAnalysis as analyze,
  listSourceFiles as sourceFiles,
  listServerReachable as serverReachable,
};
