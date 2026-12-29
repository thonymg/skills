import {
  CORE_CONSTANT, buildGlobRegex, calculateSha, filterNewFindings,
  formatEnvLine, formatFindingsReport, formatPosix, listSuggestedOptions, mapSortedKeys,
} from './core-pure.mjs';
import {
  createWorkspaceAdapter, formatReferenceSections, loadMarkdownSection,
  parseJsonFile, parseOptionList, parseOptionValue, saveJsonFile, stopWithError,
} from './cli-adapter.mjs';
import { createTaskCommands } from './task-adapter.mjs';

export function createCore(options) {
  const ws = createWorkspaceAdapter(options);
  const commands = createTaskCommands(options, ws);
  return {
    ROOT: ws.rootDir,
    STATE_DIR: ws.stateDir,
    MAX_PASSES: CORE_CONSTANT.MAX_PASSES,
    rel: ws.formatRelativePath,
    fileHash: ws.calculateFileHash,
    git: ws.runGitCommand,
    inGit: ws.isInsideGitTree,
    loadState: ws.loadState,
    saveState: ws.saveState,
    openTask: ws.getOpenTask,
    inScope: ws.isInScope,
    waivers: ws.loadWaivers,
    waived: ws.isWaived,
    changedFiles: ws.listChangedFiles,
    scopeTreeHash: ws.calculateScopeTreeHash,
    addedLines: ws.listAddedFileLines,
    withBaselineWorktree: ws.runInBaselineWorktree,
    siblingSkill: ws.findSiblingSkill,
    cmdStart: commands.executeStart,
    cmdStep: commands.executeStep,
    cmdWaive: commands.executeWaive,
    approveWaivers: commands.approveWaivers,
    cmdHook: commands.executeHook,
    recordVerify: commands.recordVerify,
    newFindings: filterNewFindings,
    commonChecks: commands.buildCommonChecks,
    finalize: commands.finalizeReport,
    takeFlag: parseOptionValue,
    takeList: parseOptionList,
    suggestOptions: listSuggestedOptions,
    printFindings: formatFindingsReport,
    readSection: loadMarkdownSection,
    printSections: formatReferenceSections,
    formatEnvLine,
  };
}

export {
  calculateSha, calculateSha as sha,
  formatPosix, formatPosix as posix,
  parseJsonFile, parseJsonFile as readJSON,
  mapSortedKeys, mapSortedKeys as sortKeys,
  saveJsonFile, saveJsonFile as writeJSON,
  stopWithError, stopWithError as die,
  buildGlobRegex, buildGlobRegex as globRe,
  parseOptionValue, parseOptionValue as takeFlag,
  parseOptionList, parseOptionList as takeList,
  listSuggestedOptions, listSuggestedOptions as suggestOptions,
  formatFindingsReport, formatFindingsReport as printFindings,
  loadMarkdownSection, loadMarkdownSection as readSection,
  formatReferenceSections, formatReferenceSections as printSections,
  formatEnvLine,
};
