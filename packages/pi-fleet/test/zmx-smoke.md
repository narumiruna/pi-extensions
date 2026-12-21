# Pi Fleet zmx smoke test

Run this optional test on Linux with zmx 1.0.2, Bash, `stty`, util-linux `script`, local Unix sockets, and working pseudo-terminals (PTYs). The repository development dependencies must already be installed. From the repository root, build the local extension and pass the absolute path to the zmx executable:

```bash
npm run build --workspace @narumitw/pi-fleet
npm run smoke:pi-fleet:zmx -- "$(command -v zmx)"
```

The smoke uses the repository's Pi CLI and loads `packages/pi-fleet/dist/index.ts` from a temporary profile. It sets `PI_OFFLINE=1`, disables project trust in that profile, and starts with a private home, runtime, working directory, and `ZMX_DIR`. It does not inherit model credentials, submit editor input, or send a first task. A process fixture covers first-task delivery.

Check the JSON result for the zmx version, terminal ID, Pi session ID and PID. A successful run verifies that:

1. The production adapter creates one detached session. The real Pi TUI joins the authenticated Fleet group in the requested directory, and the private launcher deletes itself.
2. A PTY attaches, types `first-` without pressing Enter, and detaches with `Ctrl+\`. The child accepts a Fleet notification while detached.
3. A second PTY restores the notification and appends `second` to the existing input. The screen shows `first-second`. Both detaches leave zero clients and the same authenticated Pi session and PID.
4. The child accepts a Fleet shutdown request, leaves the group, and exits with status zero. The last 80 scrollback lines and screen do not contain the launch credentials.

The smoke checks the private session list before each attach because `zmx attach` can create a missing session. It uses the full terminal ID with `ZMX_SESSION_PREFIX` unset. On success or failure, cleanup targets only the test's randomly prefixed session in the private socket directory and verifies that the list is empty before removing the temporary files. This removes the remaining shell; a normal Fleet shutdown does not kill a zmx session.
