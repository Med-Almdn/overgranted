# Contributing

Thanks for helping. Bug reports, wrong matches and missing risky commands are all useful.

## Report a problem

Open an issue with the rule, the command or tool call, what you expected and what the report said. **Replace secrets, names and paths with made-up ones.** Do not attach your real settings, session history or full report.

For a security problem, follow [SECURITY.md](SECURITY.md) instead.

## Make a change

You need Node.js 22 or later.

```sh
npm install
npm run build
npm run typecheck
npm run lint
npm test
```

All of these must pass. For a large change, open an issue first so we can agree on the approach.

The code follows the data:

| Folder | Job |
|---|---|
| `src/collect` | Read settings and history |
| `src/match` | Compare rules with past tool calls |
| `src/assess` | Find risks, hide secrets, grade |
| `src/report` | Terminal, HTML and JSON output |
| `src/fix` | Preview, apply and undo |

## Rules

- No network code, and no runtime dependencies.
- Use only made-up data in tests. `test/fixtures/home.ts` creates a fake home folder.
- `dist/cli.js` reads your real home folder. To try a command on made-up data, call `run()` with the fake home, as `test/run.test.ts` does.
- When a match is uncertain, mark the rule `unsure`. Do not call it unused.
- `fix` must never add access, and `fix` and `undo` must ask before they write.
- Add a test for each bug you fix.
- AI tools are fine. Read and test what you submit, because you are responsible for it.
