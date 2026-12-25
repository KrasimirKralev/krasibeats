# Contributing

Thank you for looking. Bug reports, ideas and pull requests are all welcome, from musicians as much
as from programmers.

## Report a bug

Open an [issue](https://github.com/KrasimirKralev/krasibeats/issues/new/choose) and paste what
`krasibeats doctor` prints. Read it first: it names your devices and folders. Say what you did, what
you expected and what happened. A security problem goes [the private way](SECURITY.md).

## Propose a change

For a small fix, send a pull request. For anything bigger, open an idea issue first, so you do not
build something that cannot go in.

1. Fork the repository and make a branch.
2. Set up the program: [Development](docs/development.md).
3. Write the test first and watch it fail.
4. Make it pass, without weakening another test. A test that says "never" or "keep" holds a rule of
   the program; if you think the rule is wrong, say so in the pull request.
5. Run the checks:

   ```bash
   npm run typecheck
   npm test
   npm run test:screen
   ```

6. Open the pull request. GitHub also builds the engine and drives the whole program.

A pull request is easier to take when it:

- does one thing,
- adds no dependency, or says why it needs one,
- adds the row in [`docs/api.md`](docs/api.md) for a new or changed command,
- shows errors to people as plain sentences,
- keeps every button reachable by keyboard and readable in both window styles,
- says how you measured it, if it changes sound. Nobody can hear a diff,
- does not change the song format without talking about it first.

Commit messages are `type: description` in lowercase, for example `fix: keep the loop on undo`. The
types are `feat`, `fix`, `refactor`, `docs`, `style`, `test` and `chore`.

## Licence of contributions

KrasiBeats is licensed under the [GNU Affero General Public License, version 3 or later](LICENSE). By
sending a pull request you agree that your change is licensed the same way. Send only work that you
wrote or have the right to license like this. Samples, fonts and pictures need a free licence, with
the notice beside the files.

## How we treat each other

The [Code of Conduct](CODE_OF_CONDUCT.md) applies.
