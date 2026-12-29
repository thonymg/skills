import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CORE_CONSTANT } from './core-pure.mjs';
import { COMMENT_FIX, findComments, formatComment } from './comment-lexer.mjs';

export function listAddedLines(root, baseline, file) {
  const run = (args) => spawnSync('git', args, { cwd: root, encoding: CORE_CONSTANT.ENCODING_UTF8, maxBuffer: CORE_CONSTANT.MAX_GIT_BUFFER });
  if (run(['ls-files', '--error-unmatch', '--', file]).status !== 0) return () => true;
  const ranges = [...run(['diff', '-U0', '--no-ext-diff', baseline, '--', file]).stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)]
    .map(([, start, count]) => [Number(start), Number(start) + Number(count ?? 1) - 1]);
  return (from, to) => ranges.some(([start, end]) => start <= end && from <= end && to >= start);
}

export function findAddedComments(root, baseline, files) {
  return files.filter((file) => fs.existsSync(path.join(root, file)) && fs.statSync(path.join(root, file)).isFile()).flatMap((file) => {
    const comments = findComments(file, fs.readFileSync(path.join(root, file), CORE_CONSTANT.ENCODING_UTF8));
    if (!comments.length) return [];
    const isAdded = listAddedLines(root, baseline, file);
    return comments.filter((comment) => isAdded(comment.line, comment.end));
  });
}

export function runCommentsCliIfMain(metaUrl) {
  const isMain = Boolean(process.argv[1]) && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(metaUrl));
  if (!isMain) return;
  const [baseline, ...files] = process.argv.slice(2);
  const comments = findAddedComments(process.cwd(), baseline, files);
  for (const comment of comments) console.log(formatComment(comment));
  if (comments.length) console.log(COMMENT_FIX);
  process.exitCode = comments.length ? CORE_CONSTANT.EXIT_FAIL : CORE_CONSTANT.EXIT_PASS;
}
