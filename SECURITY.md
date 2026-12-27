# Security

## Report a problem privately

Please do not open a public issue. On this repository's GitHub page, open the **Security** tab and choose **Report a vulnerability**. Only the maintainers can see the report.

Include the version, your operating system, and steps to repeat the problem with made-up data. Do not send real keys, settings or session history.

Fixes go into the latest version.

## What counts

- A secret appears in a report or an error message
- `fix` adds access or edits a file it should not
- `fix` or `undo` changes something without a yes
- `undo` restores the wrong content or writes to the wrong place
- Text from settings or history controls the terminal
- The tool sends anything without a yes, or sends more than the summary it shows
- Someone other than the author can read the results in the inbox

Secrets are hidden by pattern, so some formats will be missed. A report with a made-up example of a missed format is welcome. Text that is hidden but not reported as a secret is expected.

## What to report as a normal issue

- A risky command or tool that the report does not flag
- A rule that is wrongly called used or unused
- A grade you disagree with

The [open problems in the README](README.md#help-make-it-better) are known. For problems in Claude Code itself, contact Anthropic.
