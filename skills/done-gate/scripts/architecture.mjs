import {
  buildMatcher, buildViolationKey, formatViolation,
  hasCopiedCode, listMutualImports, validateArchitecture,
} from './architecture-core.mjs';
import { buildArchitecture, findViolations, listFolderImports } from './architecture-fs-adapter.mjs';

export {
  buildArchitecture, buildMatcher, buildViolationKey, findViolations,
  formatViolation, hasCopiedCode, listFolderImports, listMutualImports, validateArchitecture,
};
