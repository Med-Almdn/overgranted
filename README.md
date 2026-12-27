<p align="center"><img src="docs/logo.svg" width="264" alt="A key with two green teeth and three extra orange ones"></p>

<h1 align="center">overgranted</h1>

<p align="center">See what Claude Code can do on your computer, what it actually did, and what to lock down.</p>

<p align="center"><b>Works offline · No runtime dependencies · Changes nothing until you choose</b></p>

<p align="center"><a href="#get-your-first-report">Get started</a> · <a href="#what-the-report-shows">What it shows</a> · <a href="#how-the-grade-works">The grade</a> · <a href="#how-fix-and-undo-keep-you-safe">Fix and undo</a> · <a href="#limits">Limits</a></p>

<p align="center"><b>English</b> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.fr.md">Français</a></p>

<p align="center"><img src="docs/demo.svg" width="744" alt="A terminal report with grade F, 28 out of 100. It flags a rule that allows any Bash command, a key saved inside a rule, and an unused rule that can delete GitHub repositories."></p>

<p align="center"><i>Real output on made-up data.</i></p>

## Why

Clicking "always allow" is quick, and Claude Code can save a rule each time. Over the months these rules pile up, and it is easy to forget what you allowed. Some let Claude delete files, send data to any website or run any command.

overgranted compares what you **allowed** with what Claude **really used**, and points out the access you can take back.

In the logo, the green teeth are the access Claude uses. The orange ones are the extra.

## Get your first report

You need [Node.js](https://nodejs.org) 22 or later. Open a terminal in your project's main folder and run:

```sh
npx overgranted
```

This prints a report and changes nothing.

<!-- Owner: delete the next paragraph after the first npm release. -->
Version 0.1.0 is not on npm yet. Until it is, [run it from source](#run-it-from-source).

Next, if you want:

```sh
npx overgranted fix      # preview safer settings, then choose which to apply
npx overgranted undo     # see what will be restored, then choose yes or no
```

## What the report shows

Each time you choose "always allow", Claude Code can save a rule. overgranted compares those rules with the tool calls in your session history. The report has:

- **A grade** from A to F and a score out of 100.
- **Rule use:** how many allow rules were used, were not used, or are marked "could not tell".
- **Problems,** most serious first, one line each. Add `--problems` to see the reason and, where there is one, a suggested fix.
- **MCP servers:** how many you have and how many were used. Add `--servers` to list each one. A server you added recently can show no calls.
- **The history it checked,** with dates, and what the report cannot see.

A rule is called unused only when at least 20 recorded actions, going back 7 days or more, could have used it, and no recorded action was lost to a damaged file. If even one use is certain, it counts as used. Otherwise the report says it could not tell.

## How the grade works

The score starts at 100 and stops at 0. The first problem of each kind costs the most.

| Grade | A | B | C | D | F |
|---|---|---|---|---|---|
| Score | 90 or more | 80 to 89 | 70 to 79 | 60 to 69 | below 60 |

| Problem | Points lost | Each one after | At most | Grade if it is the only problem |
|---|---|---|---|---|
| Permission checks are off (`bypassPermissions` is the default mode) | 45 | | 45 | F |
| Any shell command is allowed, such as `Bash(*)` | 35 | | 35 | D |
| A password or key is saved in an allow rule | 25 | | 25 | C |
| A rule can run almost any command, such as `Bash(python *)`, or change any file | 21 | 2 | 25 | C |
| Another broad risky rule was not used, such as `Bash(rm *)` | 11 | 10 | 31 | B |
| Another broad risky rule was used, or its use is unclear | 11 | 3 | 20 | B |
| A session in the last 30 days ran with permission checks off | 11 | | 11 | B |
| Claude read a sensitive file, such as `.env` (counted per kind of file) | 5 | 5 | 15 | A |
| An exact risky command was not used, such as `Bash(rm -rf dist)` | 2 | 2 | 10 | A |
| Another allow rule was not used | 1 | 1 | 10 | A |

Past reads stop costing points once your user settings block those files. If a settings file cannot be read, the report shows `?` instead of a grade.

A rule is risky when it lets Claude do one of these without asking:

- run almost any command, such as `Bash(python *)` or `Bash(docker *)`
- delete files, force push, or change database data
- merge code, publish, deploy, send messages, make payments or change who has access
- read passwords, or read or change any file on the computer
- send data to any website, such as `Bash(curl *)` or `WebFetch` without a domain
- change Claude's own settings or your shell's startup files

These weights are a judgment call. Read the problems first and treat the grade as a summary.

## Commands and options

| Command | What it does |
|---|---|
| `overgranted` | Show the report. Changes nothing. |
| `overgranted --json` | Print the report as JSON. |
| `overgranted fix` | Preview safer settings, then choose which to apply. |
| `overgranted undo` | Show what the last fix changed, then ask before restoring it. |

| Option | What it does |
|---|---|
| `--all` | Include every project found in your history. |
| `--problems` | Explain every problem: the reason, the rules, where it happened and the fix. Without it, each problem gets one line, for the first 10. |
| `--servers` | List every MCP server and how often it was used. Without it, the report only counts them. |
| `--check` | Exit with code 3 if a rule has a high or medium problem, permission checks are off by default, or there is no grade. For scripts and CI. |
| `--force` | With `undo`: restore files even if they changed since the fix. |
| `--help`, `-h` | Show the help. |
| `--version`, `-v` | Show the version. |

By default the report covers your user settings, the project you are in, and your organization's managed settings file if there is one.

The exit code is 0 when the command worked, 1 when it failed and 2 for wrong usage. A bad grade still exits with 0. With `--check`, it can also be 3.

For sensitive files, `--problems` and `--json` list the projects they were read from and the dates, but not the folders. The suggested deny rules contain file names. Check both before you share a report.

In the JSON, `history.incomplete` is true when some recorded actions could not be read. `since` on a rule is the date of the oldest action that could have used it.

## How fix and undo keep you safe

What `fix` changes:

- It removes rules that allow any command, hold a password or key, are risky, or were not used. Claude then asks before doing those things, and your narrower rules, such as `Bash(git status)`, keep working.
- It moves a risky rule to `ask` only when removing it would not make Claude ask, for example `Read(./.env*)` or a rule that a wider allow rule still covers.
- If Claude read files that often hold passwords, such as `.env`, it offers to block them in your user settings. The new deny rules use the names of the files Claude read and cover every project. If you have no user settings file, it creates one.
- It leaves your other settings alone and never edits your organization's managed settings.

How you stay in control:

- `fix` shows a numbered list. Type the numbers you want, such as `1,3` or `2-4`, or `all`. Press Enter to change nothing.
- `undo` shows what it will restore and waits for your yes. Without an interactive terminal, neither command changes anything.
- `fix` saves a backup in `~/.overgranted/backups` first. It stops if a settings file changed after the preview.
- `undo` restores the original files byte for byte. It skips a file you edited after the fix, unless you add `--force`. You then lose those later edits.

What to know before you choose:

- The project's `.claude/settings.json` may be shared with your team. The preview says so when `fix` would change it.
- Removing a rule that holds a key does not cancel the key. Replace the key with a new one.
- Blocking `.env` files also stops Claude from editing them. A script that Claude runs may still read them. If you use Claude Code's sandbox, commands in it may lose access to these files too.
- `fix` does not turn off `bypassPermissions`. Change that by hand.
- On Windows, files are written in place to keep their permissions. A crash during that write could leave a partial file. `npx overgranted undo --force` restores it from the backup. On macOS and Linux, the file is replaced in one step.

## Privacy

The tool has no network code, and a test checks the source for it. It uses no AI model and has no runtime dependencies. npx itself does contact npm to download the package.

It reads these files on your computer:

| File | Used for |
|---|---|
| `~/.claude/settings.json` | Your rules and default mode |
| `.claude/settings.json` and `.claude/settings.local.json` in the project | Project rules |
| Your organization's managed settings, if present | Organization rules |
| `~/.claude.json` and `.mcp.json` in the project | MCP server names |
| `~/.claude/projects/**/*.jsonl` | Past tool calls, from all projects |

Session files also hold your prompts and Claude's replies. The tool reads past them and keeps only tool names, tool inputs, dates and project folders.

It writes a file only when you use `fix` or `undo`.

## Limits

**"Used" and "unused" can be wrong**

- "Unused" means unused in the history still on this computer. Old sessions may have been deleted.
- Scripts can act without leaving a record.
- Tool calls you rejected still count as used.
- Sandboxed commands can use a WebFetch rule without a record.

**Risks can be missed**

- Risky tools are recognized by name. An unusual one can be missed, and a harmless one can be flagged.
- Rules that run your project's own scripts, such as `Bash(npm run *)` or `Bash(make *)`, are not called risky. What they can do depends on those scripts.
- Reads of sensitive files are found by looking at the command. A file read by a script passed to a shell as a heredoc is not seen.

**Reports and backups can hold secrets**

- Secrets are hidden by pattern, so check a report before you share it. It also shows your rules and file paths.
- Some hidden text is not reported as a saved secret. The tool hides anything that looks like one, and reports only clear cases.
- Backups in `~/.overgranted` stay after undo and may contain secrets. On Windows they get the folder's permissions. Delete them when you no longer need them.

**Where it works**

- Run it in the project's main folder. Claude Code does not load all project settings when it starts in a subfolder, and the report follows the same rules. It shows a warning, but the grade can look better than in the main folder.
- `CLAUDE_CONFIG_DIR` is not supported. If it is set, reports and `fix` stop with a message.
- The automated tests run on Windows, macOS and Linux. So far it has been used on real history only on Windows.
- In a folder that has its own copy of `overgranted` in `node_modules`, npx may run that copy. For a project you do not trust, install the tool with `npm install -g overgranted` and run `overgranted`.

## Other tools

These projects cover similar ground, and each may suit you better. This is based on their READMEs in December 2026.

| Tool | What it offers | Choose it when |
|---|---|---|
| [AI Access Auditor](https://github.com/dirmedmr-alt/ai-access-auditor) | Desktop app and command line for Claude Code, Codex, Gemini CLI, Cursor and more. Shows unused access, removes it with undo, and can ask before an agent acts. | You use several agents, or want a desktop app or live approval. |
| [downscope](https://github.com/bogdancolceriu/downscope) | Python command line for Claude Code. Compares rules with history, suggests missing rules, writes a proposed minimal policy, and checks a repository in CI. | You want a CI check, a policy file, or a comparison over time. |
| [GrantGuard](https://github.com/OpenVanta/GrantGuard) | Local web page for Claude Code. Groups allow rules by risk and removes the ones you select. | You want to review rules in a browser and pick them one by one. |

overgranted is for a quick check of Claude Code: one command, one grade, plain reasons, and a fix you can undo.

## Run it from source

```sh
git clone https://github.com/Med-Almdn/overgranted.git
cd overgranted
npm install
npm run build
```

Then go to the main folder of the project you want to check:

```sh
node /path/to/overgranted/dist/cli.js
```

## Development

```sh
npm test            # tests, on made-up data
npm run typecheck
npm run lint
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Report security problems as described in [SECURITY.md](SECURITY.md).

AI agents helped to build this project.

## License

[MIT](LICENSE)
