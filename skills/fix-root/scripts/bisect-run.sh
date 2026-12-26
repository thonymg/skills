#!/usr/bin/env bash
set -u

die() { echo "bisect-run: $*" >&2; exit 2; }
need_value() { [ "$2" -ge 2 ] || die "$1 needs a value"; }

command -v git >/dev/null 2>&1 || die "git not found"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "not inside a git repository"

good=""; bad="HEAD"; repeat=1; keep=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --good)   need_value "$1" "$#"; good="$2"; shift 2 ;;
    --bad)    need_value "$1" "$#"; bad="$2"; shift 2 ;;
    --keep)   need_value "$1" "$#"; keep+=("$2"); shift 2 ;;
    --repeat) need_value "$1" "$#"; repeat="$2"; shift 2 ;;
    --) shift; break ;;
    *) die "unknown argument: $1" ;;
  esac
done

case "$repeat" in (*[!0-9]*|"") die "--repeat takes a positive integer" ;; esac
[ "$repeat" -ge 1 ] || die "--repeat takes a positive integer"

[ -n "$good" ] || die "usage: bisect-run.sh --good <ref> [--bad <ref>] [--keep <path>]... -- <repro-cmd>"
[ "$#" -ge 1 ] || die "no repro command given after --"
if [ "$#" -eq 1 ]; then repro_cmd="$1"; else repro_cmd="$(printf '%q ' "$@")"; fi

git rev-parse --verify --quiet "$good^{commit}" >/dev/null || die "not a commit: $good"
git rev-parse --verify --quiet "$bad^{commit}" >/dev/null || die "not a commit: $bad"
good_sha="$(git rev-parse "$good^{commit}")"; bad_sha="$(git rev-parse "$bad^{commit}")"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  die "working tree is dirty — commit or stash first; bisect checks out other commits and would carry or clobber these changes"
fi

workdir="$(mktemp -d)"
keep_dir="$workdir/keep"
predicate="$workdir/predicate.sh"
start_dir="$PWD"
start_ref="$(git symbolic-ref --quiet --short HEAD || git rev-parse HEAD)"

cleanup() {
  git bisect reset >/dev/null 2>&1
  [ "$(git rev-parse --abbrev-ref HEAD)" = "$start_ref" ] || git checkout -q "$start_ref" 2>/dev/null
  for path in "${keep[@]+"${keep[@]}"}"; do
    case "$path" in /*) dest="$path" ;; *) dest="$start_dir/$path" ;; esac
    if [ ! -e "$dest" ] && [ -e "$keep_dir/$path" ]; then
      mkdir -p "$(dirname "$dest")"
      cp -R "$keep_dir/$path" "$dest"
    fi
  done
  rm -rf "$workdir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$keep_dir"
for path in "${keep[@]+"${keep[@]}"}"; do
  [ -e "$path" ] || die "--keep path not found: $path"
  mkdir -p "$keep_dir/$(dirname "$path")"
  cp -R "$path" "$keep_dir/$path"
done

{
  echo '#!/usr/bin/env bash'
  echo 'set -u'
  printf 'cd %q || exit 125\n' "$start_dir"
  for path in "${keep[@]+"${keep[@]}"}"; do
    printf 'mkdir -p "$(dirname %q)"; cp -R %q %q\n' "$path" "$keep_dir/$path" "$path"
  done
  echo 'status=0'
  echo "for _ in \$(seq 1 $repeat); do"
  echo "  ( eval $(printf '%q' "$repro_cmd") )"
  echo '  rc=$?'
  echo '  if [ "$rc" -ge 128 ]; then rc=1; fi'
  echo '  if [ "$rc" -ne 0 ]; then status=$rc; break; fi'
  echo 'done'
  for path in "${keep[@]+"${keep[@]}"}"; do
    printf 'if git ls-files --error-unmatch %q >/dev/null 2>&1; then git checkout -q -- %q; else rm -rf %q; fi\n' \
      "$path" "$path" "$path"
  done
  echo 'exit $status'
} > "$predicate"
chmod +x "$predicate"

at_commit() { git checkout -q "$1" 2>/dev/null || return 125; "$predicate" >/dev/null 2>&1; }

echo "== predicate: $repro_cmd"
at_commit "$good_sha"; good_rc=$?
at_commit "$bad_sha"; bad_rc=$?
git checkout -q "$start_ref" 2>/dev/null
if [ "$good_rc" -ne 0 ]; then
  echo "FAIL: the predicate already fails at --good $good (exit $good_rc) — this range is not a regression." >&2
  echo "      Wrong good ref, a repro file missing at $good (pass --keep <file>), or a build that can't run there (exit 125)." >&2
  exit 1
fi
if [ "$bad_rc" -eq 0 ]; then
  echo "FAIL: the predicate passes at --bad $bad — it does not reproduce the bug there." >&2
  exit 1
fi
echo "== endpoints confirmed: good passes, bad fails"

echo "== bisecting  bad=$bad  good=$good  ($(git rev-list --count "$good_sha..$bad_sha") commits)"
git bisect start "$bad_sha" "$good_sha" --  >/dev/null || die "git bisect start failed"

log="$workdir/bisect.log"
git bisect run "$predicate" >"$log" 2>&1

culprit="$(grep -oE '^[0-9a-f]{7,40} is the first bad commit' "$log" | head -1 | cut -d' ' -f1)"
if [ -z "$culprit" ]; then
  tail -n 20 "$log" | sed 's/^/   | /'
  echo "bisect-run: bisect did not converge — check the predicate's exit codes (0=good, non-zero=bad, 125=skip)" >&2
  exit 1
fi
echo "== converged in $(grep -c '^running' "$log") step(s)"

git bisect reset >/dev/null 2>&1
echo "== monotonicity re-check"

at_commit "$culprit"; culprit_rc=$?
parent="$(git rev-parse --quiet --verify "${culprit}^" 2>/dev/null || true)"
parent_rc=0
if [ -n "$parent" ]; then at_commit "$parent"; parent_rc=$?; fi
git checkout -q "$start_ref" 2>/dev/null

unreliable=0
[ "$culprit_rc" -ne 0 ] || { echo "   culprit does NOT reproduce the bug" >&2; unreliable=1; }
if [ -n "$parent" ]; then
  [ "$parent_rc" -eq 0 ] || { echo "   parent is ALSO bad — the range has more than one transition" >&2; unreliable=1; }
else
  echo "   culprit is the root commit — no parent to verify against"
fi

if [ "$unreliable" -eq 1 ]; then
  echo "UNRELIABLE: the history is not monotonic over this range, so a single" >&2
  echo "first-bad-commit is not a meaningful answer. Read the range instead:" >&2
  echo "  git log -p $good..$bad -- <failing-subsystem>" >&2
  exit 1
fi
echo "   parent good, culprit bad — single transition confirmed"

echo "== first bad commit: $culprit"
git --no-pager show --stat --oneline "$culprit" | head -15
echo "Where the behavior CHANGED, not automatically the root cause — it may have"
echo "exposed a latent bug. Read the diff before concluding: git show $culprit"
exit 0
