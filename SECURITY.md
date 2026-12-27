# Security

## Report a problem privately

Please do not open a public issue. On this repository's GitHub page, open the **Security** tab and choose **Report a vulnerability**. Only the maintainers can see the report.

Include the version, your operating system, and steps to repeat the problem with made-up data. Do not send real keys, settings or session history.

Fixes go into the latest version.

## What counts

- A secret appears in a report, an error message or the share card
- The share card shows a rule, command, path or project name
- `fix` adds access or edits a file it should not
- `fix` or `undo` changes something without a yes
- `undo` restores the wrong content or writes to the wrong place
- Text from settings or history runs as code in the HTML report, or controls the terminal
- The tool contacts the network

Secrets are hidden by pattern, so some formats will be missed. A report with a made-up example of a missed format is welcome. Text that is hidden but not reported as a secret is expected.

## What to report as a normal issue

- A risky command or tool that the report does not flag
- A rule that is wrongly called used or unused
- A grade you disagree with

The [limits in the README](README.md#limits) are known. For problems in Claude Code itself, contact Anthropic.
