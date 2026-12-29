import { COMMENT_FIX, findComments, formatComment, getLanguage, isRegexStart } from './comment-lexer.mjs';
import { findAddedComments, listAddedLines, runCommentsCliIfMain } from './comment-git-adapter.mjs';

runCommentsCliIfMain(import.meta.url);

export { COMMENT_FIX, findAddedComments, findComments, formatComment, getLanguage, isRegexStart, listAddedLines };
