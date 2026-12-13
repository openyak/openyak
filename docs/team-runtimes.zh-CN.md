# 团队运行时与本地 CLI

[macOS 安装包](packaging.md)只提供 Codex CLI。从源码启动时，默认也只启用 Codex CLI。开发版需要额外启用 Claude Code 时，可在启动前显式设置 `OPENYAK_ENABLE_CLAUDE=1`。自定义 CLI 也需要单独配置。未启用的引擎保留原有成员配置，不会自动把其工作转给 Codex。同一个账号可供多个成员使用，每次执行会重新建立上下文。用户只需要找对应的 Bot，历史、目标、待办与授权由 OpenYak Core 管理。

## 内置引擎

先在本机登录对应的引擎。Bot 的模型留空时，Codex 跟随当前账号目录中标为默认的模型，Claude Code 使用 SDK 默认值。登录过期、额度不足、模型不可用或引擎不支持所需的权限配置时，本次执行失败。不会自动切换账号、改用另一个引擎或提升权限。模型调用可产生费用，发送给引擎的上下文可能包含目标、授权范围内的资料和协作记录。

| 操作 | 可用能力 |
| --- | --- |
| 向成员咨询 | 使用独立的空目录。桌面端 Codex 对话可通过 `team_propose` 暂存一份方案，正常结束后交给用户确认。对话不能执行工作或修改组织。外部入口不提供该工具。 |
| 处理已交办的目标 | 使用目标的工作副本。成员根据本轮授权获取读取或编辑能力。与其他成员协作、提交或上报问题都通过同一个结构化工具。 |
| Codex 执行工作 | 使用 [App Server 的动态工具](https://learn.chatgpt.com/docs/app-server) `team_action`。按 [Codex 权限配置](https://learn.chatgpt.com/docs/permissions) 限制本地命令的文件与网络访问，关闭外部 MCP、浏览器、插件及权限提升。 |
| Claude Code 执行工作 | 使用 [Claude Agent SDK 的进程内 MCP](https://code.claude.com/docs/en/agent-sdk/custom-tools) `mcp__openyak_team__team_action`。内建工具限定为 Read、Glob、Grep，获准编辑时再加入 Edit、Write。通过工具调用钩子检查路径，不开放 Bash、浏览器、项目设置或其他 MCP。 |

成员执行时不会得到 OpenYak 浏览器授权或其他引擎的 API 密钥。引擎本身仍须访问自己的登录配置和模型服务。运行时权限不等同于虚拟机隔离。只处理受信任的本地项目，避免在会提供给模型的资料中存放敏感信息。

Codex 沙箱还需要系统工具和平台提供的部分运行目录。macOS 上，当前捆绑的 CLI 会允许访问系统共享的 `/private/tmp`。OpenYak 拒绝在那里建立 Codex 团队执行上下文。使用默认应用数据目录，测试可用系统分配给本用户的 `$TMPDIR`。

## 接入其他 CLI

自定义 CLI 仅支持桌面原生运行时。用环境变量 `OPENYAK_TEAM_CLI` 指定**你信任的可执行文件的绝对路径**，再启动 OpenYak。程序需要在项目工作副本之外安装并自行保护，路径中不能附带命令参数。重启后可在团队成员设置选择 `custom`。移除该变量并重启即可停用。

**自定义 CLI 以当前系统用户身份运行。** 它必须自己落实文件、网络、子进程和凭据隔离。OpenYak 只传入必要的基础环境变量及授权标记，无法阻止不可信程序自行读取用户文件。第三方命令行程序需要适配下述协议才能使用。切勿将变量指向项目提供的未知脚本、通用命令解释器或模型返回的路径。

### 单轮协议 v1

每次执行以目标工作副本为当前目录启动一次程序，不经 shell，不传命令行参数。程序从标准输入读取一个 UTF-8 JSON 对象及换行，随后收到 EOF。模型名可省略。

```json
{"version":1,"input":[{"type":"text","text":"本轮说明及必要的团队上下文"}],"tools":true,"write":false,"model":"local-model"}
```

程序将唯一一个 JSON 对象写到标准输出并以状态码 0 退出。输出上限为 1 MiB，诊断请写入标准错误并避免泄露密钥。取消时应让子进程及时退出，禁止脱离本轮继续执行。

- `write=false` 时禁止改动工作副本。咨询时 `tools=false`，只能返回非空的 `text`，例如 `{"text":"今天有两件事在等验收。"}`。
- `tools=true` 时必须同时给出非空的 `text` 和一个 `action` 对象。下例仅适用于负责人交付一个已验证的计算目标。

```json
{"text":"计算完成。","action":{"action":"deliver","text":"结果为 4。","evidence":["2 + 2 = 4"]}}
```

### 协作操作

所有引擎都使用[同一份结构定义](../app/src/main/runtime/team.ts)。每个操作都有 `action` 和非空 `text`。Core 根据当前执行绑定确认调用者、项目、版本和授权范围，拒绝伪造身份、过期操作及未经授权的派工。一次执行只接受一个操作，正常结束后才提交协作状态。已写入副本的文件不随执行失败自动回滚。

| action | 附加字段与用途 |
| --- | --- |
| `delegate` | 使用名册中的 `target_id`，通过 `requires_write` 标记是否需要保存文件，可指定独立的 `reviewer_id`。批量派工改用 `assignments` 数组，最多 16 项，每项给出 `target_id`、`text`、`requires_write` 和可选的 `reviewer_id`、`after`。依赖 `after:[0]` 表示等待同一批第一个工作项，只能引用排在自己前面的项。 |
| `ask`、`reply` | 以 `target_id` 请求同事提供意见。接到同事咨询的成员用 `reply` 回复。 |
| `submit`、`deliver` | 子项执行者用 `submit`，根目标负责人用 `deliver`。两者都必须附上非空字符串数组 `evidence`，列出相对路径、验证结果等依据。 |
| `review` | 指定复核人设置布尔值 `approved` 并在 `text` 写明理由。 |
| `escalate` | 请人决定，可给出字符串数组 `options`。问题单独提交，附带的 `evidence` 会被丢弃。 |
| `report` | 记录进度，Core 会继续安排执行。 |

## 在本地验证

从仓库根目录运行。单元测试覆盖权限、身份绑定、取消、重复提交、MCP 和自定义 CLI。两个冒烟测试分别启动构建后的工作进程及捆绑的真实 CLI，模型响应来自临时回环服务。Codex 在 POSIX 上还验证可读本目录、不可读同级文件和不可写。Claude 的本地模型测试依赖 POSIX 包装脚本，Windows 下跳过。

```sh
node --test --experimental-strip-types app/test/teamRuntime.test.ts
npm run build -w app
node app/scripts/team-runtime-smoke.mjs codex
node app/scripts/team-runtime-smoke.mjs claude
```

单独测试真实模型时，在对应的冒烟测试命令末尾加 `--live`。它会使用本机登录状态，在临时空目录执行一次固定算术示例，不自动批准额外权限。此模式可能消耗模型额度。完整团队和桌面后台的验收另见[本机后台与消息入口](local-team-host.zh-CN.md)。
