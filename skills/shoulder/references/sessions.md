# Sessions

## Existing

    shoulder ls                      # name, running | exited N | ended, transports, command, folder
    shoulder share [name]            # print the line to paste (unix, read-write)
    shoulder share -read-only -t tailscale <name>
    shoulder attach [name]           # person's terminal: reattach (browser: status screen)

`ended` = over: start a new one.

## Terminal session

Needs a real TTY: **the person runs it**, in their own terminal.

    shoulder                         # their $SHELL
    shoulder -- ssh prod             # a given command
    shoulder -y -name deploy make deploy   # -y: skip the first screen, print the line

## Browser session

You may start it, if they agree. It stays in the foreground: run it as a background task
and read the line from its output.

| Need | Command | Setup |
|---|---|---|
| isolated Chrome (**default**) | `shoulder browser -y -standalone` | none |
| their Chrome, new tab | `shoulder browser -y -tabs new` | remote debugging |
| their current tab | `shoulder browser` | remote debugging |
| all tabs of a profile | `shoulder browser -tabs all -profile Work` | remote debugging |
| Safari | `shoulder browser safari` | Apple Events |

- Remote debugging: Chrome 144+, `chrome://inspect/#remote-debugging` once, then "Allow" on each share.
- Apple Events: Safari > Develop > Allow JavaScript from Apple Events.
- `SHOULDER_CHROME`: Chrome executable. `SHOULDER_CHROME_DIR`: its user data dir.

## Flags

| Flag | Effect |
|---|---|
| `-t unix` (default) | same machine, protected by file permissions |
| `-t localhost` | TCP, same machine (containers, sandboxes) |
| `-t tailscale` / `-t tailcat` | remote agent |
| `-t lan` | all interfaces: only on explicit request |
| `-port N` / `-name X` | fixed port / readable name |
| `-read-only` | watch only |
| `-linger 30m` | keep serving the final screen after exit (default 10m) |
| `-nested` | session inside a session (refused when `$SHOULDER` is set) |

Remote agent, local session: `shoulder share` also prints an `ssh -N -R` socket-forwarding line.

## Stop

The person presses `q` (browser), or exits the command (terminal). For a session **you** started:

    curl -s -X POST --unix-socket ~/Library/Caches/shoulder/<name>/sock http://shoulder/ctl/quit
