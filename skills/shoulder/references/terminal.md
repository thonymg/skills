# Terminal

`s` is the helper from SKILL.md.

## Look

| Call | Returns |
|---|---|
| `s capture-pane` | the screen now. Always before typing |
| `s status` | JSON: `running`, `exit_code`, `foreground`, `at_prompt`, `cols`, `rows`, `attached_terminals`, `read_only` |
| `s output` | what was printed, then `[offset N]` |
| `s 'output?since=N'` | only what came after offset N |

The session keeps the last 8 MiB. Long log: `s output > "$TMPDIR/out.txt"`, then search the file.

## Wait (never sleep-poll)

| Call | First line of the reply |
|---|---|
| `s 'wait?idle=1'` | `[idle: back at the prompt]` |
| `s 'wait?pattern=error%7Cfailed'` | `[matched: <line>]` (Go regex, URL-encoded; `(?i)` ignores case) |
| `s 'wait?quiet=5'` | `[quiet for 5s]` |
| any | `[exited with status N]` or `[timed out after 1m0s]` |

- `timeout=` seconds: default 60, max 1800. `lines=`: default 200 (older lines are cut).
- Conditions combine: the first one met ends the wait. `since=N` sets the starting offset.
- **A timeout does not stop the command.** Wait again.

## Type (read-write)

`s run -d '<command>'`: types it, presses Enter, waits for the prompt. Same reply shape as `wait`,
same `timeout=` and `lines=`. Only when `status.at_prompt` is true. `$?` is not returned.

`s send-keys -d '<args>'`: tmux syntax, returns `[sent N bytes] [offset M]` at once.

    s send-keys -d "'git status' Enter"     # quote text containing spaces
    s send-keys -d 'C-c'
    s send-keys -d 'Escape :wq Enter'
    s send-keys -d -- '-l typed literally'

Keys: `Enter Tab BTab Escape BSpace Space Up Down Left Right Home End PageUp PageDown Delete Insert F1-F12 C-x M-x`.
In a REPL, editor or pager: `send-keys`, never `run`.

## Inside ssh, a REPL or a container

"Back at the prompt" is judged from the **local** foreground process, so `run` and `idle=1`
can return too early (session is `ssh` itself) or time out (ssh started from the shell).
Use your own end marker and take the exit status from it:

    s send-keys -d "'make deploy; echo __END__\$?' Enter"
    s 'wait?pattern=__END__%5B0-9%5D&timeout=1800'

## Recipes

- **Babysit a job**: `capture-pane`, then `wait?pattern=(?i)error|fail|panic&idle=1&timeout=1800`
  (URL-encode the pattern). Report, repeat with `since=N`. Read-only is enough: suggest it.
- **Debug together**: reproduce with `run`, save `output`, search it; show the fix before typing it.
- **Password or y/n prompt**: theirs to answer. `wait` until it has passed.
