# Canvas terminal

The agent's terminal tool uses Git Bash. A canvas terminal is **Windows PowerShell 5.1**, on the user's screen. Choose it for commands the user should watch or a shell they will use next, not your own bulk scripting.

```bash
canvas open terminal --new
canvas -t N run 'Get-Date -Format o' --wait 3000
canvas read -t N --max 2000
```

`run` sends one command and Enter, then waits for a standard `PS path>` prompt or its timeout (18 seconds maximum). `[finished]` is a prompt heuristic, **not an exit-code or success proof**. Confirm the actual output and requested side effect. Custom prompts can make completion detection unreliable.

If it says still running or waiting for input, do not run the command again. `canvas read -t N` reads the current terminal buffer tail; `--max`/`--from` do not paginate a terminal. Keep command output small (`Select-Object -Last N`) or write verbose output to a scoped file. `canvas -t N type 'text\r'` sends raw keys (`\r` Enter, `\x03` Ctrl+C). Use `type` only when you understand what prompt is waiting; passwords/codes/cards never enter its payload.

Put global flags before payload: `canvas -t N run -- Get-ChildItem -Name`. The `--` ends CLI parsing; PowerShell's own flags remain command text. Quote Bash outer strings so `$env:NAME` and PowerShell variables reach PowerShell unchanged.

A terminal starts when its tab is used, is killed when closed or the app reloads/quits, and is not a durable background job host. Closing a busy shell may require user confirmation. Do not terminate the user's existing terminal; open one owned by this session and close it when idle.

Implementation: `src/renderer/viewport/terminals.ts`, `terminalLogic.ts`, `src/main/terminal.ts`.
