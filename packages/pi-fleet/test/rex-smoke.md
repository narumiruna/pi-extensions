# Pi Fleet Rex smoke tests

## Headless server

On Linux or macOS, obtain stable Rex 1.0.1 or newer from [Superlogical](https://www.superlogical.com/rex/docs). Verify the download against the official release checksum. Pass the absolute path to the executable named `rex`.

From the repository root, with the development dependencies installed, run:

```bash
npm run smoke:pi-fleet:rex -- /absolute/path/to/rex
```

The smoke starts its own Unix-only Rex server with a temporary home and asks the production adapter to split a real Rex pane. Check that it passes pane placement, retained focus, the requested cwd, authenticated child readiness, launch environment consumption, one kickoff delivery, and cleanup. It does not launch a Pi TUI, use model credentials, modify user settings, or connect to an existing Rex server.

## Native macOS app

Use a disposable Rex session and a temporary Pi profile that makes the same Pi Fleet build available to the parent and child. Keep **Default terminal** set to **Automatic**, and use a working directory that is already trusted in the temporary profile.

1. In a plain Rex pane, run `/fleet` and choose **New Pi session…**. Test each split direction with no first task. Confirm **Rex** appears in the launch preview, the parent retains focus, and the child appears on the correct side. Close each test block before the next split.
2. Check that the child joins the same Fleet group with the intended cwd. With a configured model and approval to spend tokens, run one launch with a harmless first task and verify that only the child receives it.
3. In the temporary profile only, repeat one launch without Fleet available to the child. Expect a partial-launch report after the readiness timeout and an open block for inspection. Restore Fleet in the child profile before retrying.

If you need to downgrade Pi Fleet, change **Default terminal** to an existing backend before installing the older version. Older versions do not accept a Rex pin.
