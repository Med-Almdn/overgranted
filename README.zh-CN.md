<p align="center"><img src="docs/logo.svg" width="140" alt="中间有钥匙孔的字母 O，圆环的四分之一是绿色"></p>

<h1 align="center">overgranted</h1>

<p align="center">看清 Claude Code 在你的电脑上能做什么、实际做过什么，以及哪些权限该收紧。</p>

<p align="center"><b>离线运行 · 无运行时依赖 · 只修改你选择的内容</b></p>

<p align="center"><a href="#生成第一份报告">开始使用</a> · <a href="#工作原理">工作原理</a> · <a href="#报告包含什么">报告内容</a> · <a href="#如何评分">评分</a> · <a href="#fix-和-undo-如何保证安全">修复与撤销</a> · <a href="#一起改进">一起改进</a></p>

<p align="center"><a href="README.md">English</a> | <b>简体中文</b> | <a href="README.fr.md">Français</a></p>

<p align="center"><img src="docs/demo.svg" width="744" alt="终端报告：等级 F，28 分（满分 100）。它指出一条允许执行任意 Bash 命令的规则、一条保存了密钥的规则，以及一条从未使用、却能删除 GitHub 仓库的规则。"></p>

<p align="center"><i>真实输出，数据为虚构。</i></p>

> 工具本身的界面和报告目前只有英文。本文译自[英文版 README](README.md)，如有出入，以英文版为准。

## 为什么需要它

点“始终允许”很方便，而每点一次，Claude Code 都可能保存一条规则。几个月下来，规则越积越多，也很容易忘记自己允许过什么。其中一些会允许 Claude 删除文件、向任意网站发送数据，或运行任何命令。

overgranted 会对比你**允许了什么**和 Claude **实际用了什么**，并指出哪些权限可以收回。

标志中，圆环代表 Claude 拥有的权限，绿色部分是它实际用到的权限。

## 工作原理

1. **读取：** 在你的电脑上读取 Claude Code 设置和过去的会话。
2. **对比：** 把每条规则与 Claude 实际做过的事进行对比。
3. **评分：** 给出 A 到 F 的等级，并按严重程度列出问题。
4. **修复：** 先备份，再修复你选择的内容，之后可以撤销。

目前只支持 Claude Code，可在 Windows、macOS 和 Linux 上运行。

## 生成第一份报告

需要 [Node.js](https://nodejs.org) 22 或更高版本。在项目的主文件夹中打开终端，运行：

```sh
npx overgranted
```

它只显示报告，不会修改你的设置。

<!-- Owner: delete the next paragraph after the first npm release. -->
0.1.0 版尚未发布到 npm。在此之前，请[从源码运行](#从源码运行)。

接下来可以按需运行：

```sh
npx overgranted fix      # 预览更安全的设置，再选择要应用哪些
npx overgranted undo     # 先看会恢复什么，再决定是否恢复
```

## 报告包含什么

- **等级：** A 到 F，以及满分 100 的分数。
- **规则使用情况：** 有多少条允许规则用过、没用过，或标为 “could not tell”（无法判断）。
- **问题：** 按严重程度排列，每项一行。加上 `--problems` 可查看原因，能修复的还会给出建议。
- **MCP 服务器：** 共有多少个、用过多少个。加上 `--servers` 可列出每一个。最近添加的服务器可能显示没有调用。
- **检查过的历史：** 包括日期范围，以及报告看不到的内容。

只有同时满足以下条件，规则才会被称为“未使用”：至少有 20 次可能用到它的操作记录，时间跨度不少于 7 天，并且没有因文件损坏而丢失记录。只要有一次使用可以确定，就算用过。其他情况下，报告会说明无法判断。

## 如何评分

从 100 分开始扣，最低 0 分。每类问题中，第一个扣分最多。

| 等级 | A | B | C | D | F |
|---|---|---|---|---|---|
| 分数 | 90 及以上 | 80 至 89 | 70 至 79 | 60 至 69 | 低于 60 |

<details>
<summary><b>查看所有问题及其扣分</b></summary>

| 问题 | 扣分 | 之后每个 | 上限 | 只有这一个问题时的等级 |
|---|---|---|---|---|
| 权限检查已关闭（默认模式为 `bypassPermissions`） | 45 | | 45 | F |
| 允许任意 shell 命令，如 `Bash(*)` | 35 | | 35 | D |
| 允许规则中保存了密码或密钥 | 25 | | 25 | C |
| 规则几乎可以运行任何命令（如 `Bash(python *)`），或修改任何文件 | 21 | 2 | 25 | C |
| 其他范围较宽的高风险规则，未使用，如 `Bash(rm *)` | 11 | 10 | 31 | B |
| 其他范围较宽的高风险规则，用过或无法确定是否用过 | 11 | 3 | 20 | B |
| 最近 30 天内有会话在关闭权限检查的情况下运行 | 11 | | 11 | B |
| Claude 读取过敏感文件，如 `.env`（按文件类型计算） | 5 | 5 | 15 | A |
| 未使用的具体高风险命令，如 `Bash(rm -rf dist)` | 2 | 2 | 10 | A |
| 其他未使用的允许规则 | 1 | 1 | 10 | A |

</details>

用户设置禁止读取这些文件后，过去的读取就不再扣分。如果某个设置文件无法读取，报告会显示 `?`，不给出等级。

如果一条规则让 Claude 不经询问就能做以下任何一件事，它就是高风险规则：

- 几乎可以运行任何命令，如 `Bash(python *)` 或 `Bash(docker *)`
- 删除文件、强制推送，或修改数据库数据
- 合并代码、发布、部署、发送消息、付款，或更改访问权限
- 读取密码，或读取、修改电脑上的任何文件
- 向任何网站发送数据，如 `Bash(curl *)` 或未限定域名的 `WebFetch`
- 修改 Claude 自己的设置，或 shell 的启动文件

这些分值是主观判断。请先看具体问题，等级只作概括。

## 命令和选项

| 命令 | 作用 |
|---|---|
| `overgranted` | 显示报告，不做任何修改。 |
| `overgranted --json` | 以 JSON 格式输出报告。 |
| `overgranted fix` | 预览更安全的设置，再选择要应用哪些。 |
| `overgranted undo` | 显示上次修复改了什么，询问后再恢复。 |
| `overgranted feedback` | 显示一份简短摘要，由你决定是否发送给作者。 |

| 选项 | 作用 |
|---|---|
| `--all` | 包括历史中出现的所有项目。 |
| `--problems` | 详细说明每个问题：原因、相关规则、发生在哪里以及如何修复。不加时，每个问题只占一行，最多显示前 10 个。 |
| `--servers` | 列出所有 MCP 服务器及其使用次数。不加时，报告只显示数量。 |
| `--check` | 如果有规则存在高或中等级别的问题、默认关闭了权限检查，或无法评级，则以代码 3 退出。适用于脚本和 CI。 |
| `--force` | 与 `undo` 一起使用：即使文件在修复后又被修改过，也恢复。 |
| `--help`、`-h` | 显示帮助。 |
| `--version`、`-v` | 显示版本。 |

<details>
<summary><b>更多运行说明：文件夹、npx、退出代码和 JSON</b></summary>

默认情况下，报告涵盖你的用户设置、当前项目，以及组织的托管设置文件（如果有）。

请在项目的主文件夹中运行。Claude Code 在子文件夹中启动时不会加载全部项目设置，因此等级可能比实际情况更好看。如果设置了 `CLAUDE_CONFIG_DIR`，报告和 `fix` 会停止并给出提示。

如果某个文件夹的 `node_modules` 中有自己的 `overgranted`，npx 可能会运行那个副本。对于不信任的项目，请用 `npm install -g overgranted` 安装，再运行 `overgranted`。

退出代码：0 表示命令正常完成，1 表示失败，2 表示用法错误。即使等级很差，退出代码仍为 0。使用 `--check` 时，还可能为 3。

对于敏感文件，`--problems` 和 `--json` 会列出读取发生在哪些项目以及日期，但不列出所在文件夹。建议的 deny 规则中含有文件名。机密信息按特征隐藏，可能有遗漏，因此分享报告前请先通读一遍。想安全地分享结果，请使用 `overgranted feedback`。

在 JSON 中，如果有些操作记录无法读取，`history.incomplete` 为 true。规则的 `since` 是可能用到该规则的最早一次操作的日期。

</details>

## fix 和 undo 如何保证安全

`fix` 会做的修改：

- 删除允许任意命令、含有密码或密钥、有风险或未使用的规则。之后 Claude 做这些事之前会先询问，而你范围更窄的规则（如 `Bash(git status)`）仍然有效。
- 只有当删除规则并不能让 Claude 先询问时，才把高风险规则移到 `ask`，例如 `Read(./.env*)`，或仍被更宽的允许规则覆盖的规则。
- 如果 Claude 读取过常含密码的文件（如 `.env`），它会提议在用户设置中禁止读取。新的 deny 规则使用 Claude 读取过的文件名，对所有项目生效。如果你没有用户设置文件，它会创建一个。
- 不改动其他设置，也绝不修改组织的托管设置。

决定权在你手中：

- `fix` 会显示带编号的列表。输入想要的编号，如 `1,3` 或 `2-4`，或输入 `all`。直接按回车则不做任何修改。
- `undo` 会显示将恢复的内容，并等你确认。如果不在交互式终端中运行，这两个命令都不会修改任何内容。
- `fix` 会先把备份保存到 `~/.overgranted/backups`。如果设置文件在预览后发生变化，它会停止。
- `undo` 会逐字节恢复原文件。修复后你又编辑过的文件会被跳过，除非加上 `--force`，但那样会丢失之后的编辑。

<details>
<summary><b>选择之前需要知道</b></summary>

- 项目的 `.claude/settings.json` 可能与团队共享。如果 `fix` 要修改它，预览中会说明。
- 删除含有密钥的规则并不会让密钥失效。请更换新的密钥。
- 禁止读取 `.env` 文件后，Claude 也无法编辑它们。Claude 运行的脚本仍可能读取这些文件。如果你使用 Claude Code 的沙盒，其中的命令也可能无法访问这些文件。
- `fix` 不会关闭 `bypassPermissions`，请手动修改。
- `~/.overgranted` 中的备份在 `undo` 之后仍会保留，可能含有机密。在 Windows 上，它们沿用文件夹的权限。不再需要时请删除。
- 在 Windows 上，文件会直接在原位置写入，以保留其权限。如果写入时发生崩溃，文件可能不完整，可用 `npx overgranted undo --force` 从备份恢复。在 macOS 和 Linux 上，文件会一步完成替换。

</details>

## 隐私

检查过程离线进行，不使用 AI 模型，也没有运行时依赖。不过，npx 本身会连接 npm 下载软件包。

除非你选择[分享结果](#一起改进)，否则任何内容都不会离开你的电脑。

它会读取电脑上的这些文件：

| 文件 | 用途 |
|---|---|
| `~/.claude/settings.json` | 你的规则和默认模式 |
| 项目中的 `.claude/settings.json` 和 `.claude/settings.local.json` | 项目规则 |
| 组织的托管设置（如果有） | 组织规则 |
| `~/.claude.json` 和项目中的 `.mcp.json` | MCP 服务器名称 |
| `~/.claude/projects/**/*.jsonl` | 所有项目过去的工具调用 |

会话文件中也有你的提示词和 Claude 的回复。工具会略过它们，只保留工具名称、工具输入、日期和项目文件夹。

除了回答是否分享的问题之外，只有使用 `fix` 或 `undo` 时，它才会写入文件。

## 一起改进

overgranted 刚刚起步，每多一个人试用，它就能变得更好。你可以通过两种方式帮忙。

**1. 分享你的结果**

```sh
npx overgranted feedback
```

它会显示一份摘要，包括你的等级、一些数量和发现的问题类型，然后询问是否发送。如果你的网络无法访问该地址，可以复制文字自行发送，或[提交 issue](https://github.com/Med-Almdn/overgranted/issues/new)。issue 是公开的。

**是否分享由你决定。** 你第一次在终端中看到报告后，工具会询问一次是否把摘要发送给作者。按回车表示不发送，输入 `s` 可以先查看将要发送的原文。在脚本中运行，或使用 `--json`、`--check` 时，它不会询问。`~/.overgranted` 中的一个小文件会记录已经询问过。

| 分享 | 说明 |
|---|---|
| 同意后发送 | 工具版本、操作系统、Node.js 版本、等级、分数、一些数量和问题类型 |
| 绝不发送 | 规则、命令、文件名、项目名、服务器名、提示词、密钥 |
| 发送到哪里 | Cloudflare 上的一个小型收件箱，只有作者可以读取，[代码在这里](https://github.com/Med-Almdn/overgranted/tree/main/inbox)。它只保存摘要和时间，不保存你的 IP 地址。Cloudflare 在建立连接时会处理该地址。 |

只有 [`src/send.ts`](src/send.ts) 可以使用网络，并有一项测试确认其他文件都没有联网代码。

**2. 帮忙解决待解决的问题**

| 待解决的问题 | 需要什么帮助 |
|---|---|
| 脚本中的操作和部分沙盒中的操作不会留下记录，已删除的会话也无法检查。因此“未使用”的规则可能其实用过。 | 还可以读取哪些本地记录的想法 |
| 被你拒绝的工具调用仍算作用过。 | 在 `src/match` 中修复，并附上测试 |
| 工具按名称识别风险，因此有些会漏掉，有些无害的会被误报。 | 被漏掉或误报的工具名称 |
| 运行项目自身脚本的规则，如 `Bash(npm run *)`，不会被视为高风险。 | 检查这些脚本实际内容的方法 |
| 如果脚本以 heredoc 形式运行，它读取的敏感文件不会被发现。 | 示例，或在 `src/assess` 中修复 |
| 机密信息按特征识别，因此有些会漏掉，有些被隐藏但没有报告。 | 被漏掉的密钥格式的虚构示例。请勿发送真实密钥。 |
| 目前只在 Windows 上用真实历史试过。 | 来自 macOS 和 Linux 用户的反馈 |
| 不支持 `CLAUDE_CONFIG_DIR`。 | 在 `src/collect` 中修复，并附上测试 |

[CONTRIBUTING.md](CONTRIBUTING.md)（英文）介绍了如何开始。欢迎第一次参与开源的朋友。

## 其他工具

这些项目功能相近，可能更适合你。以下内容依据它们 2026 年 12 月的官方页面。

| 工具 | 功能 | 适合的情况 |
|---|---|---|
| [AI Access Auditor](https://github.com/dirmedmr-alt/ai-access-auditor) | 桌面应用和命令行，支持 Claude Code、Codex、Gemini CLI、Cursor 等。显示未使用的权限，可删除并撤销，还能在代理操作前询问。 | 你使用多个代理，或想要桌面应用或实时审批。 |
| [downscope](https://github.com/bogdancolceriu/downscope) | 用于 Claude Code 的 Python 命令行工具。将规则与历史对比，建议缺少的规则，生成最小权限策略草案，并可在 CI 中检查仓库。 | 你需要 CI 检查、策略文件，或跨时间对比。 |
| [GrantGuard](https://github.com/OpenVanta/GrantGuard) | 用于 Claude Code 的本地网页。按风险对允许规则分组，并删除你选中的规则。 | 你想在浏览器中查看规则并逐条选择。 |
| [PermitLint](https://dev.to/nekoautomata/permitlint-audit-claude-code-and-codex-permissions-locally-43em) | 命令行工具，检查 Claude Code 和 Codex 设置中的高风险权限，不修改文件。 | 你也使用 Codex，或只想检查设置。 |

overgranted 适合快速检查 Claude Code：一条命令、一个等级、清楚的理由，以及可以撤销的修复。

## 从源码运行

```sh
git clone https://github.com/Med-Almdn/overgranted.git
cd overgranted
npm install
npm run build
```

然后进入要检查的项目的主文件夹：

```sh
node /path/to/overgranted/dist/cli.js
```

## 参与贡献与安全

提交 pull request 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 中的说明报告。

本项目在 AI 代理的协助下完成。

## 许可证

[MIT](LICENSE)
