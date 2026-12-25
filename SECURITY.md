# Security

## Report a problem privately

Please do not open a public issue for a security problem.

1. Open the repository's **Security** tab.
2. Press **Report a vulnerability**, or go straight to
   [the form](https://github.com/KrasimirKralev/krasibeats/security/advisories/new).
3. Say what you did, what happened, what you expected, your version and your distribution.

Only the maintainer sees the report. Do not paste your access token or anything else private.

This is a small project with no fixed response time. Fixes go into the newest release.

## What is in scope

KrasiBeats is a program on your own computer. The parts that guard it:

- **The local API.** The core listens on `127.0.0.1` only, checks the `Host` header and wants a
  token. A web page, another user of the computer or another machine that gets past this is a
  problem to report.
- **The token.** It is in `~/.config/krasibeats/token`, readable by you only, and is new at each
  start of the core. A way for another process or user to get it is a problem to report.
- **The agent's tools.** The agent in the window gets the KrasiBeats commands and nothing else. One
  of them, the import, reads a sound file by its full path, on purpose. A tool that runs a program,
  writes outside the song folder, deletes a recording or stops a take is a problem to report. So is a
  tool that reads anything outside the song folder other than a sound file given to the import, and
  text inside a song that makes the agent do something outside its tools.
- **The tool server.** `krasibeats mcp` marks every caller as an agent, so no agent connected through
  it can stop a take. A way for one to do that is a problem to report.
- **Opening files.** A crafted song folder, imported project or sound file that makes KrasiBeats
  write or read outside the song folder, use the network, or run something.
- **The window** loading anything from outside the program.
- **The install, uninstall and package scripts.**

## What is not in scope

- What a program that already runs as you can do. It can read your token and your files without
  KrasiBeats.
- What your own agent can do with its own shell and files. KrasiBeats limits only the tools it
  offers.
- Bugs in PipeWire, ffmpeg, Electron, Claude Code or another program. Report them to that project,
  and tell us if the way KrasiBeats uses it makes the problem worse.

More on how this works: [Safety](docs/agents.md#safety).
