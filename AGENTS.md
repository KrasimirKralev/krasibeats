# Instructions for coding agents

This file is for an agent that works **on this repository**. To drive the program itself, read
[`docs/agents.md`](docs/agents.md).

## Read first

- [`docs/architecture.md`](docs/architecture.md): the three processes.
- [`docs/api.md`](docs/api.md): the commands and events. It is the contract.
- [`docs/design-decisions.md`](docs/design-decisions.md): rules with their reasons and tests.
- [`docs/development.md`](docs/development.md): build, run, test, add a command.

## Layout

| Folder | What |
| --- | --- |
| `core/src/commands/` | The one command table. Window, CLI, MCP and HTTP all use it. |
| `core/src/model/` | The song and the edits on it. |
| `core/src/agent/`, `core/src/mcp/` | The agent in the window and the MCP server. |
| `screen/src/` | The window (React). |
| `app/` | The Electron shell. |
| `engine/src/` | The C++ engine. Its tests are in `engine/src/tests/`. |
| `bin/` | Command line and start scripts. |
| `share/` | Templates for the systemd units and the desktop file, and the recorded bass (`share/bass`, built by `scripts/make-bass-kit.ts`). |
| `tests/screen/` | Playwright against a mock core. |
| `tests/acceptance/` | The real window, core and engine on a virtual sound device. |
| `tests/package/` | Installs a finished package in a clean container and uses it. |

## Checks

```bash
npm ci
npm run typecheck
npm test
npm run test:screen
npx vitest run core/src/store/settings.test.ts   # one unit test file
```

`npm run test:screen` needs Google Chrome. Acceptance tests need a built engine; see
[Development](docs/development.md#tests). Run them on a branch in GitHub if your machine cannot.

## Rules

- Test first. Watch the test fail for the right reason, then make it pass. Never weaken a test.
- A new or changed command: the definition, a test, the row in `docs/api.md`, then the window.
- TypeScript runs as it is, with types stripped by Node. No `enum`, no `namespace`, no parameter
  properties. Imports name the `.ts` file.
- Style: 2 spaces, semicolons, single quotes, trailing commas, lines up to 100 characters. For TS and
  TSX: `npx prettier --write <files>` (the options are in `.prettierrc.json`). CSS stays compact and
  is not run through prettier.
- Comments say why, not what.
- An error a person can meet is a plain sentence (`UserError`). Details go to the log.
- The window works with the keyboard alone and meets WCAG AA in both styles, at 1280×720 and larger.
  Add new words and states to the contrast tests.
- Commits are `type: description`, lowercase, imperative.
- No new dependency without a reason. No change to the song format without agreement.

## Never

- Never point a test or a trial run at the real `~/.config/krasibeats` or `~/Music`. Set
  `XDG_CONFIG_HOME`, `XDG_RUNTIME_DIR` and `KB_SONGS_DIR` to throwaway folders and start the core
  with `--engine fake --port 0`.
- Never connect to real audio devices or play sound from a test. `scripts/device-smoke.sh` is the one
  check that opens a real interface, and only a person starts it.
- Never start a real agent turn (`agent.send`, `tests/agent/battery.ts`) unless you were asked to. It
  spends the user's account.
- Never print, log or commit the access token, and never put it on a command line.
- Never claim what a change sounds like. Measure it, or say it was not checked.
