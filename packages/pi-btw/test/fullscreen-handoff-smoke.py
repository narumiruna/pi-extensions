"""Run with uv run python packages/pi-btw/test/fullscreen-handoff-smoke.py.

Use the existing built package, a local provider, and an isolated Unix PTY.
The six default cases check dedicated handoff for regular Pi and fullscreen-only BTW.
For fullscreen Pi splits, open/close no-reset means no restart, CSI ?1049h/l or CSI 2J.
After Ctrl+C in search, wait for a completed frame with the full-width Main editor.
Add --main-submission or --opened-while-streaming for more split-pane routes.
Add --external-editor for a saved Main edit in both split layouts and Pi modes.
Add --floating-switch for idle and gated main runs with floating BTW in both modes.
The fixture binds F6 for split and regular floating routes, not for fullscreen mouse routes.
Keep all runtime fixtures and transcripts outside the repository, also on failure.
"""

import argparse
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import subprocess
import tempfile
import termios
import time
import unicodedata

ROOT = Path(__file__).resolve().parents[3]
ARTIFACTS = Path(tempfile.mkdtemp(prefix="btw-fullscreen-handoff-"))
ANSI = re.compile(r"\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]")
ALT_ROW = re.compile(rb"\x1b\[(\d+);1H\x1b\[2K(.*?)(?=\x1b\[(?:\d+;\d+H|\?25[hl]|\?2026l)|\Z)",
                     re.DOTALL)
FRAME_END = b"\x1b[?2026l"
FLOATING_TITLE = re.compile(r"╭╴ ?BTW ╶─+[^╮\r\n]*╮")
FLOATING_ANSWER_ROW = re.compile(r"btw-pty-row-\d{3}")
HEIGHT, WIDTH = 40, 140
F6 = b"\x1b[17~"
QUESTION = "BTW_PTY_ONLY_QUESTION"
SIDE_DRAFT = "SIDE_PTY_ONLY_DRAFT"


def click(x, y):
    # Real SGR primary-button press and release, with 1-based terminal coordinates.
    return f"\x1b[<0;{x};{y}M\x1b[<0;{x};{y}m".encode()


def fixture():
    path = ARTIFACTS / "fixture.ts"
    imports = "import {existsSync, readFileSync, renameSync, watch, writeFileSync} from 'node:fs';\n"
    for package, names in [
        ("pi-ai", "createAssistantMessageEventStream"),
        ("pi-tui", "TuiMainScreen, TuiAltScreen"),
    ]:
        module = ROOT / f"node_modules/@earendil-works/{package}/dist/index.js"
        imports += f"import {{{names}}} from {json.dumps(str(module))};\n"
    path.write_text(imports + """
export default function(pi) {
  const config = JSON.parse(readFileSync('scenario.json', 'utf8'));
  const record = {requests: 0, baseline: -1, mainMessages: -1, userMessages: [], errors: [],
    calls: [], settled: [], inputs: [], branch: []};
  const save = () => {
    writeFileSync('record.tmp', JSON.stringify(record));
    renameSync('record.tmp', 'record.json');
  };
  const messages = ctx => ctx.sessionManager.getBranch().filter(e => e.type === 'message').map(e => e.message);
  const count = ctx => messages(ctx).length;
  const content = m => typeof m.content === 'string' ? m.content :
    m.content.filter(p => p.type === 'text').map(p => p.text).join('');
  const pending = new Set();
  const gate = signal => new Promise((resolve, reject) => {
    let finished = false;
    const finish = error => {
      if (finished) return;
      finished = true;
      watcher.close(); clearTimeout(timer); signal?.removeEventListener('abort', abort);
      pending.delete(abort);
      error ? reject(error) : resolve();
    };
    const abort = () => finish(new Error('Main gate aborted'));
    const check = () => { if (existsSync('release-main')) finish(); };
    const watcher = watch('.', check);
    const timer = setTimeout(() => finish(new Error('Main gate timed out')), 20000);
    pending.add(abort);
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) abort(); else check();
  });
  let starts = 0;
  for (const Type of [TuiMainScreen, TuiAltScreen]) {
    const start = Type.prototype.start;
    Type.prototype.start = function(...args) {
      const result = start.apply(this, args);
      writeFileSync('terminal-start', String(++starts));
      return result;
    };
  }
  pi.registerProvider('btw-local-smoke', {
    api: 'btw-local-smoke', apiKey: 'local-only', baseUrl: 'http://unused.invalid',
    models: [{id: 'fixture', name: 'fixture', reasoning: false, input: ['text'],
      contextWindow: 128000, maxTokens: 4096,
      cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}}],
    streamSimple(model, context, options) {
      record.requests++;
      const users = context.messages.filter(m => m.role === 'user').map(content);
      record.userMessages = users;
      const side = users.at(-1)?.includes('<side_question>\\nBTW_PTY_ONLY_QUESTION\\n</side_question>');
      const kind = side ? 'side' : users.at(-1) === config.seed ? 'seed' :
        users.at(-1) === config.steer ? 'steer' : users.at(-1) === config.main ? 'main' : 'unexpected';
      const expected = config.streaming ? ['seed', 'side', 'steer', 'main'] :
        config.main ? ['side', 'main'] : ['side'];
      const call = {kind, users, completed: false};
      record.calls.push(call);
      const mainUsers = kind === 'seed' ? [config.seed] : kind === 'steer' ? [config.seed, config.steer] :
        config.streaming ? [config.seed, config.steer, config.main] : [config.main];
      // BTW quotes the captured main branch inside one user message; it must not
      // import later main completion, steering, or the new Main prompt implicitly.
      const sidePrompt = ['Answer this side question without modifying the main conversation.', '',
        '<side_question>', 'BTW_PTY_ONLY_QUESTION', '</side_question>', '', '<conversation_context>',
        config.streaming ? `User: ${config.seed}` : 'No prior conversation context was available.',
        '</conversation_context>'].join('\\n');
      const cleanSide = side && JSON.stringify(users) === JSON.stringify([sidePrompt]);
      if (kind !== expected[record.calls.length - 1] ||
          (side ? !cleanSide : JSON.stringify(users) !== JSON.stringify(mainUsers)) ||
          (!side && context.messages.some(m => content(m).includes('btw-pty-row-')))) {
        record.errors.push('Unexpected provider request or side/main contamination');
        save();
        throw new Error(record.errors.at(-1));
      }
      save();
      const answer = side ? Array.from({length: 100}, (_, i) => `btw-pty-row-${String(i).padStart(3, '0')}`).join('\\n') :
        `LOCAL_COMPLETED_${kind.toUpperCase()}`;
      const message = {role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: [{type: 'text', text: answer}],
        usage: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}},
        stopReason: 'stop', timestamp: 0};
      const stream = createAssistantMessageEventStream();
      const complete = () => {
        call.completed = true;
        save();
        stream.push({type: 'done', reason: 'stop', message});
      };
      if (kind === 'seed') {
        stream.push({type: 'start', partial: {...message, content: []}});
        writeFileSync('main-active', 'ready');
        gate(options?.signal).then(complete, error => {
          record.errors.push(error.message); save();
          stream.push({type: 'error', reason: 'aborted', error: {...message,
            stopReason: 'aborted', errorMessage: error.message}});
        });
      } else complete();
      return stream;
    },
  });
  pi.on('session_start', (_event, ctx) => {
    record.baseline = count(ctx);
    save();
    writeFileSync('ready', 'ready');
  });
  pi.on('input', event => {
    record.inputs.push({text: event.text, streamingBehavior: event.streamingBehavior});
    save();
  });
  // agent_end is not idle: queued steering or retries can still start another run.
  pi.on('agent_settled', (_event, ctx) => {
    record.settled.push(messages(ctx).map(m => ({role: m.role, text: content(m)})));
    save();
  });
  pi.registerCommand('smoke-parent', {
    description: 'Record restored input and stop the smoke',
    handler: async (_args, ctx) => {
      record.mainMessages = count(ctx);
      record.branch = messages(ctx).map(m => ({role: m.role, text: content(m)}));
      record.editor = ctx.ui.getEditorText();
      save();
      writeFileSync('parent-input', 'ok');
      ctx.shutdown();
    },
  });
  pi.on('session_shutdown', () => {
    for (const abort of [...pending]) abort();
    save(); writeFileSync('shutdown', 'ok');
  });
}
""", encoding="utf8")
    return path


def smoke(mode, layout, extension, scenario="default", opening="direct"):
    suffix = "" if scenario == "default" else f"-{scenario}-{opening}"
    work = ARTIFACTS / f"{mode}-{layout}{suffix}"
    work.mkdir()
    streaming = scenario == "opened-while-streaming"
    editing = scenario == "external-editor"
    click_main = editing and mode == "fullscreen"
    kitty_binding = editing and mode == "regular" and layout == "left-pane"
    typeahead = editing and mode == "regular" and layout == "right-pane"
    floating = layout == "floating"
    native_split = mode == "fullscreen" and layout in ("left-pane", "right-pane")
    mouse = floating and mode == "fullscreen"
    main = f"MAIN_PTY_ONLY_{work.name}" if scenario != "default" else None
    if editing:
        main = "MAIN_EDITEDx"
        (work / "editor.cjs").write_text("""
const fs = require("node:fs");
const file = process.argv[2];
if (fs.readFileSync(file, "utf8") !== "MAIN") process.exit(1);
fs.writeFileSync(file, "MAIN_EDITED");
""")
    seed = f"GATED_PTY_ONLY_{work.name}" if streaming else None
    steer = f"STEER_PTY_ONLY_{work.name}" if streaming else None
    (work / "scenario.json").write_text(json.dumps({
        "main": main, "seed": seed, "steer": steer, "streaming": streaming,
    }))
    agent = work / "agent"
    agent.mkdir()
    settings = agent / "pi-btw.json"
    btw_settings = {"layout": layout, "fullscreenCopyOnSelect": False}
    if layout != "fullscreen" and not mouse:
        btw_settings["keybindings"] = {"switchPane": "f6"}
    settings.write_text(json.dumps(btw_settings))
    original_settings = settings.read_bytes()
    pi_settings = {"tuiMode": mode, "quietStartup": True}
    if editing:
        pi_settings["externalEditor"] = "node editor.cjs"
    (agent / "settings.json").write_text(json.dumps(pi_settings))
    # Use a documented non-default binding, independent of WSL/macOS defaults.
    bindings = {"tui.altScreen.search": "ctrl+f"}
    if kitty_binding:
        bindings.update({"app.editor.external": "shift+enter", "tui.input.newLine": "ctrl+j"})
    (agent / "keybindings.json").write_text(json.dumps(bindings))
    master, slave = pty.openpty()
    env = dict(os.environ, PI_CODING_AGENT_DIR=str(agent), TERM="xterm-256color", NO_COLOR="1")
    env.pop("PI_TUI_WRITE_LOG", None)
    command = ["node", str(ROOT / "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
               "-e", str(ROOT / "packages/pi-btw"), "-e", str(extension),
               "--provider", "btw-local-smoke", "--model", "fixture", "--offline", "--no-approve",
               "--no-context-files", "--no-extensions", "--no-skills", "--no-prompt-templates",
               "--no-themes", "--no-tools", "--no-session"]
    child = None
    output = bytearray()
    mark = 0
    deadline = time.monotonic() + 60  # Separate, bounded startup allowance.

    def text():
        # Do not send the next input while a native frame is only partly read.
        end = output.rfind(FRAME_END)
        return ANSI.sub("", output[mark:end].decode(errors="replace")) if end >= mark else ""

    def painted_rows():
        # Pi fullscreen paints changed rows with absolute positions and clears each row first.
        # Replay completed paints since the last screen clear, including unchanged title rows.
        screen = [""] * HEIGHT
        end = output.rfind(FRAME_END)
        start = max(0, output.rfind(b"\x1b[2J", 0, end))
        for match in ALT_ROW.finditer(output, start, end):
            y = int(match[1])
            if 1 <= y <= HEIGHT:
                screen[y - 1] = ANSI.sub("", match[2].decode(errors="replace")).rstrip()
        return screen

    def native_main_frame():
        # Require a fresh rule in a completed paint, not just a search dismissal.
        border = "─" * WIDTH
        if border not in text():
            return False
        screen = "\n".join(painted_rows())
        return (f"{border}\n\n{border}" in screen and
                not any(token in screen for token in ("│", "Shift+Enter", "btw-pty-row-", QUESTION, SIDE_DRAFT)))

    def check_regular_prompt():
        # Regular Pi repaints from home, then moves vertically from the last
        # painted row to the cursor. Check where the first new text landed.
        restored = output[output.rfind(b"\x1b[?1049l"):].decode(errors="replace")
        _, clear, repaint = restored.partition("\x1b[2J\x1b[H\x1b[3J")
        assert clear, "Regular Pi reused its pre-editor screen"
        frame, _, cursor = repaint.partition(FRAME_END.decode())
        lines = ANSI.sub("", frame).replace("\r", "").split("\n")
        moves, typed, _ = cursor.partition("RESTORED_PRINTABLE")
        row = len(lines) - 1 + moves.count("\n")
        for distance, direction in re.findall(r"\x1b\[(\d+)([AB])", moves):
            row += int(distance) * (1 if direction == "B" else -1)
        assert typed and 0 < row < len(lines) - 2, (row, lines)
        assert lines[row - 1] == lines[row + 1] == "─" * WIDTH, (row, lines)
        assert not lines[row].strip() and lines[row + 2].startswith("/"), (row, lines)

    def main_editor_row():
        screen = painted_rows()
        border = "─" * WIDTH
        if click_main:
            border = "─" * ((WIDTH - 1) // 2)
            index = 0 if layout == "right-pane" else 2
            screen = [line.partition("│")[index].rstrip() for line in screen]
        # The editor's top rule displays the working indicator during a main run.
        for row in range(HEIGHT - 2, 0, -1):
            top = screen[row - 1]
            working = top.startswith("── ") and " Working " in top and top.endswith("──")
            if screen[row + 1] == border and (top == border or working):
                return row + 1  # Convert to a 1-based mouse coordinate.
        raise AssertionError(f"{work.name}: could not locate the painted native editor: {screen[-10:]}")

    def cells(text):
        return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1
                   for c in text if not unicodedata.combining(c))

    def floating_geometry():
        # The fixed title identifies the frame, not occurrences of BTW in the transcript.
        screen = painted_rows()
        for top, line in enumerate(screen):
            title = FLOATING_TITLE.search(line)
            if not title:
                continue
            left = cells(line[:title.start()])
            width = cells(title[0])
            rule = f"╰{'─' * (width - 2)}╯"
            for bottom, row in enumerate(screen[top + 1:], top + 1):
                col = row.find(rule)
                if col >= 0 and cells(row[:col]) == left:
                    return left, top, width, bottom - top + 1
        return None

    def floating_transcript_point(bounds):
        left, top, width, height = bounds
        screen = painted_rows()
        for row in range(top + 1, top + height - 1):
            for match in FLOATING_ANSWER_ROW.finditer(screen[row]):
                col = cells(screen[row][:match.start()])
                if left < col < left + width - 1:
                    return col + 1, row + 1
        raise AssertionError(f"{work.name}: no answer text painted inside the floating frame")

    def floating_draft(draft):
        screen = painted_rows() if mouse else text().splitlines()
        return any(re.search(rf"│ *{re.escape(draft)} *│", line) for line in screen)

    def floating_main_draft(draft):
        if mouse:
            return painted_rows()[main_editor_row() - 1].strip() == draft
        return any(line.strip() == draft for line in text().splitlines())

    def split_draft(draft, *, side):
        on_left = side == (layout == "left-pane")
        for line in painted_rows():
            left, divider, right = line.partition("│")
            if divider and (left if on_left else right).strip() == draft:
                return True
        return False

    def until(predicate, label):
        while not predicate():
            if child.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError(f"{work.name}: failed {label}: {text()[-2500:]}")
            if select.select([master], [], [], 0.02)[0]:
                try:
                    output.extend(os.read(master, 65536))
                except OSError:
                    if child.poll() is None:
                        raise

    def send(data):
        nonlocal mark
        mark = len(output)
        os.write(master, data)

    def submit_main(prompt, switch):
        if floating:
            send(f"{prompt}\r".encode())
        else:
            send(switch + prompt.encode())
            until(lambda: split_draft(prompt, side=False), "draft in split Main editor")
            send(b"\r")

    def rows():
        return [int(n) for n in re.findall(r"btw-pty-row-(\d{3})", text())]

    def record():
        return json.loads((work / "record.json").read_text())

    def completed(kind):
        return any(call["kind"] == kind and call["completed"] for call in record()["calls"])

    def settled(answer):
        return any(any(m["role"] == "assistant" and m["text"] == answer for m in branch)
                   for branch in record()["settled"])

    def starts():
        path = work / "terminal-start"
        return int(path.read_text() or "0") if path.exists() else 0

    def check_no_reset(start, expected_starts, action):
        assert starts() == expected_starts, f"{action} restarted the terminal"
        for sequence in (b"\x1b[?1049h", b"\x1b[?1049l", b"\x1b[2J"):
            assert output.find(sequence, start) == -1, f"{action} emitted {sequence!r}"

    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))
        child = subprocess.Popen(command, cwd=work, env=env, stdin=slave, stdout=slave,
                                 stderr=slave, start_new_session=True)
        os.close(slave)
        slave = None
        # Interaction timing starts after the child readiness handshake only.
        until(lambda: (work / "ready").exists(), "session readiness")
        deadline = time.monotonic() + 40
        if native_split:
            until(native_main_frame, "initial fullscreen Main editor")
        parent_starts = starts()
        if streaming:
            send(f"{seed}\r".encode())
            until(lambda: (work / "main-active").exists(), "gated main provider readiness")
            assert not completed("seed") and not record()["settled"], record()
        open_mark = len(output)  # Include the manager and composer across their separate sends.
        if opening == "manager":
            send(b"/btw\r")
            until(lambda: "Start side thread" in text(), "BTW manager")
            send(b"\r")  # Select the first manager action, not a direct question route.
            until(lambda: "Enter send" in text(), "empty side-thread composer")
            send(f"{QUESTION}\r".encode())
        else:
            send(f"/btw {QUESTION}\r".encode())
        until(lambda: "btw-pty-row-099" in text(), "last answer row")
        if floating:
            assert starts() == parent_starts, "Floating BTW started another terminal"
            until(lambda: floating_geometry() if mouse else FLOATING_TITLE.search(text()), "floating BTW title")
            send(SIDE_DRAFT.encode())
            until(lambda: floating_draft(SIDE_DRAFT), "initial draft in floating BTW editor")
            discard = "MAIN_PTY_DISCARD_WITH_CTRL_C"
            switch = F6
            if mouse:
                btw_geometry = floating_geometry()
                assert btw_geometry is not None, "BTW frame was not visible before switching"
                editor_y = main_editor_row()
                assert not painted_rows()[editor_y - 1], "BTW draft was routed to Main"
                switch = click(5, editor_y)
            send(switch + discard.encode())
            until(lambda: floating_main_draft(discard), "draft in native Main editor")
            if mouse:
                assert floating_geometry() == btw_geometry, "BTW bounds changed when Main received focus"
                assert floating_draft(SIDE_DRAFT), "BTW lost its draft when Main received focus"
                assert not any("F6 switch" in line for line in painted_rows()), "Unbound F6 shown in mouse route"
                send(click(1, main_editor_row()) + b"PREFIX_")
                until(lambda: floating_main_draft(f"PREFIX_{discard}"),
                      "native mouse caret placement before Main draft")
            send(b"\x03")
            until(lambda: output.rfind(FRAME_END) >= mark and
                  (not mouse or not painted_rows()[main_editor_row() - 1]), "native Main Ctrl+C clear")
            # The provider checks the exact next prompt: the discarded text must not reach it.
            assert starts() == parent_starts and not (work / "shutdown").exists(), "Main Ctrl+C left Pi"
        elif native_split:
            check_no_reset(open_mark, parent_starts, "Opening the native split")
            assert any("│" in row and "BTW focus" in row for row in painted_rows()), "Missing native split"
        else:
            assert starts() >= 2, "No dedicated terminal start"
        if main:
            open_starts = starts()
            switch = b"" if floating else F6
            if streaming:
                assert not completed("seed"), "Gated main completed before BTW opened"
                submit_main(steer, switch)
                switch = b""
                until(lambda: any(item["text"] == steer and item.get("streamingBehavior") == "steer"
                                  for item in record()["inputs"]), "native main steering acceptance")
                assert not completed("seed"), "Steering was not submitted during the main run"
                (work / "release-main").write_text("release")
                until(lambda: completed("seed") and completed("steer") and
                      settled("LOCAL_COMPLETED_STEER"), "gated main and steering agent_settled")
            if editing:
                send(SIDE_DRAFT.encode())
                until(lambda: split_draft(SIDE_DRAFT, side=True), "initial split BTW draft")
                if click_main:
                    # A release in a later dispatch lets the native click request focus again.
                    x = 4 if layout == "right-pane" else WIDTH - 4
                    event = f"\x1b[<0;{x};{main_editor_row()}".encode()
                    send(event + b"M")
                    until(lambda: "Main focus" in text(), "Main focus after mouse press")
                    send(event + b"m")
                    if layout == "right-pane":
                        # The selector restores Pi's editor without a key reaching the split.
                        send(b"/thinking\r")
                        until(lambda: "No reasoning" in text(), "native thinking selector")
                        row = next(i for i, line in enumerate(painted_rows(), 1) if "No reasoning" in line)
                        send(click(x, row))
                        until(lambda: "Thinking level: off" in text(), "mouse selection of off")
                        send(click(x, main_editor_row()))
                else:
                    send(F6)
                if kitty_binding:
                    send(b"\x1b[?7u\x1b[?1;2c")  # Kitty flags and device attributes replies.
                send(b"MAIN")
                until(lambda: split_draft("MAIN", side=False), "initial Main draft")
                shortcut = b"\x1b\r" if kitty_binding else b"\x07"
                send(shortcut + (b":q!\r" if typeahead else b""))
                until(lambda: starts() > open_starts and output.rfind(b"\x1b[2J") >= mark and
                      split_draft("MAIN_EDITED", side=False) and split_draft(SIDE_DRAFT, side=True) and
                      any("btw-pty-row-099" in line for line in painted_rows()), "fresh split after external editor")
                assert starts() == open_starts + 1, "Expected exactly one split restart"
                open_starts = starts()
                send(b"x")
                until(lambda: split_draft(main, side=False), "first separate Main character after editing")
                assert record()["requests"] == 1, "Editor return submitted the draft"
                send(b"\r")
            else:
                submit_main(main, switch)
            until(lambda: completed("main") and settled("LOCAL_COMPLETED_MAIN"),
                  "new main provider completion and agent_settled while BTW remains open")
            assert starts() == open_starts, "Terminal restarted before main completion"
            if floating:
                switch = F6
                if mouse:
                    until(lambda: floating_geometry() == btw_geometry, "BTW frame at its original bounds")
                    switch = click(*floating_transcript_point(btw_geometry))
                suffix = "_RETAINED"
                send(switch + suffix.encode())
                until(lambda: floating_draft(SIDE_DRAFT + suffix), "retained draft edited in floating BTW")
                if mouse:
                    assert floating_geometry() == btw_geometry, "BTW bounds changed when focus returned"
            else:
                draft = SIDE_DRAFT + "_RETAINED" if editing else SIDE_DRAFT
                send(F6 + (b"_RETAINED" if editing else draft.encode()))
                until(lambda: split_draft(draft, side=True), "draft in split BTW editor after main settlement")
                send(b"\x15")
                until(lambda: not split_draft(draft, side=True), "split BTW draft cleared")
        if floating:
            send(b"\x03")
            until(lambda: output.rfind(FRAME_END) >= mark and
                  (not mouse or not any(FLOATING_TITLE.search(line) for line in painted_rows())),
                  "floating close redraw")
            assert starts() == parent_starts, "Closing floating BTW restarted the terminal"
        else:
            send(b"\x1b[5~")
            until(lambda: bool(rows()), "native PageUp redraw")
            assert 99 not in rows() and max(rows()) < 99, "PageUp did not move away from end"
            page_rows = rows()
            # Wheel coordinates must be inside the BTW pane in both split layouts.
            x = 110 if layout == "right-pane" else 10
            send(f"\x1b[<64;{x};5M".encode())
            until(lambda: bool(rows()), "native wheel redraw")
            assert 99 not in rows() and min(rows()) < min(page_rows), "Wheel did not scroll earlier"
            send(b"\x06")  # Configured native search binding.
            until(lambda: "Shift+Enter" in text(), "nested search overlay")
            send(b"\x1b")
            until(lambda: bool(rows()), "search cancellation redraw")
            assert "Shift+Enter" not in text(), "Search did not close"
            # Reopen search: hard cancellation must close the ROOT under nested focus.
            send(b"\x06")
            until(lambda: "Shift+Enter" in text(), "reopened nested search")
            before = starts()
            send(b"\x03")
            if native_split:
                until(native_main_frame, "clean full-width Main editor after nested Ctrl+C")
                check_no_reset(mark, before, "Closing the native split")
            else:
                until(lambda: starts() > before, "parent terminal start handshake")
        # This write is separate from Ctrl+C and occurs only after restoration.
        send(b"RESTORED_PRINTABLE")
        until(lambda: "RESTORED_PRINTABLE" in text(), "first separate parent printable")
        if editing and mode == "regular":
            check_regular_prompt()
        send(b"\x15/smoke-parent\r")  # Clear the observed draft, then execute locally.
        until(lambda: (work / "parent-input").exists(), "parent slash command")
        until(lambda: (work / "shutdown").exists(), "orderly session shutdown")
        child.wait(timeout=5)
        assert child.returncode == 0, child.returncode
        final = record()
        kinds = ["seed", "side", "steer", "main"] if streaming else ["side", "main"] if main else ["side"]
        assert final["requests"] == len(kinds) and not final["errors"], final
        assert [call["kind"] for call in final["calls"]] == kinds, final
        assert all(call["completed"] for call in final["calls"]), final
        # Pi persists one structured system message when the first main run starts.
        expected_branch = [{"role": "system", "text": ""}] if main else []
        for prompt, answer in ([(seed, "SEED"), (steer, "STEER"), (main, "MAIN")] if streaming else
                               [(main, "MAIN")] if main else []):
            expected_branch.extend([{"role": "user", "text": prompt},
                                    {"role": "assistant", "text": f"LOCAL_COMPLETED_{answer}"}])
        assert final["baseline"] == 0 and final["mainMessages"] == len(expected_branch), final
        assert final["branch"] == expected_branch, final
        assert settings.read_bytes() == original_settings, "BTW settings changed"
        if floating:
            proofs = ["answer", "mouse-round-trip" if mouse else "F6-round-trip", "retained-side-draft",
                      "native-main-Ctrl+C", "floating-close-without-terminal-restart"]
            if mouse:
                proofs.extend(["native-main-mouse-caret", "floating-transcript-click",
                               "retained-floating-position-and-content"])
        else:
            proofs = ["answer", "PageUp", "wheel", "search-close", "nested-root-Ctrl+C"]
            if native_split:
                proofs.extend(["native-split-open-no-reset", "native-split-close-no-reset", "full-width-main-editor"])
            else:
                proofs.append("parent-start")
        result = {"parent": mode, "layout": layout, "status": "passed", "provider_requests": len(kinds),
                  "proofs": proofs + ["separate-printable", "parent-command", "shutdown",
                                      "isolated-main-messages" if main else "zero-main-messages", "unchanged-settings"]}
        if main:
            result.update(scenario=scenario, opening=opening)
            result["proofs"].extend(["main-focus", "main-provider-completion", "agent_settled-before-close"])
            if editing:
                assert [item["text"] for item in final["inputs"]].count(main) == 1, final
                if mode == "regular":
                    result["proofs"].append("restored-editor-row")
                if typeahead:
                    result["proofs"].append("no-typeahead-submit")
                if click_main:
                    result["proofs"].append("native-main-editor-click")
                if kitty_binding:
                    result["proofs"].append("kitty-shift-enter")
                result["proofs"].extend(["saved-external-edit", "fresh-split", "first-main-character",
                                         "single-main-submission", "retained-side-draft"])
            if streaming:
                result["proofs"].extend(["opened-during-main", "native-steering", "gated-agent_settled"])
        (work / "result.json").write_text(json.dumps(result, indent=2))
        print(json.dumps(result), flush=True)
    finally:
        try:
            (work / "transcript.bin").write_bytes(output)
            (work / "transcript.txt").write_text(ANSI.sub("", output.decode(errors="replace")))
        finally:
            try:
                if child is not None:
                    try:
                        os.killpg(child.pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                    try:
                        child.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=3)
            finally:
                os.close(master)
                if slave is not None:
                    os.close(slave)


if __name__ == "__main__":
    def terminate(_signal, _frame):
        raise SystemExit("Smoke terminated by caller")

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--main-submission", action="store_true",
                        help="Also submit an idle Main prompt in each split, through direct and manager openings")
    parser.add_argument("--opened-while-streaming", action="store_true",
                        help="Also open each split during a gated main run, steer, settle, and submit again")
    parser.add_argument("--external-editor", action="store_true",
                        help="Also edit Main externally, require one split restart, and submit while BTW stays open")
    parser.add_argument("--floating-switch", action="store_true",
                        help="Also switch floating focus, submit and steer Main, and retain the BTW draft")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, terminate)
    try:
        extension = fixture()
        for mode in ["regular", "fullscreen"]:
            for layout in ["fullscreen", "left-pane", "right-pane"]:
                smoke(mode, layout, extension)
            for scenario, enabled in [("main-submission", args.main_submission),
                                      ("opened-while-streaming", args.opened_while_streaming)]:
                if enabled:
                    for layout in ["left-pane", "right-pane"]:
                        for opening in ["direct", "manager"]:
                            smoke(mode, layout, extension, scenario, opening)
            if args.external_editor:
                for layout in ["left-pane", "right-pane"]:
                    smoke(mode, layout, extension, "external-editor", "manager")
            if args.floating_switch:
                for scenario in ["main-submission", "opened-while-streaming"]:
                    smoke(mode, "floating", extension, scenario)
        print("Limits: no physical IME, clipboard, platform, or parent viewport proof. "
              "The handoff matrix does not check parent drafts. "
              "Regular split parents have no native main viewport semantics.")
    finally:
        print(f"artifacts={ARTIFACTS}", flush=True)
