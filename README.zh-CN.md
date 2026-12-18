<p align="center">
  <a href="https://open-yak.com/media/team.mp4"><img src="docs/images/en/openyak-demo.gif" width="100%" alt="咖啡店老板想少浪费牛奶，又不想断货。Maya 制作补货计算器，Sam 核对算法，Priya 独立验收。秘书 Alex 向老板汇报，库存还有 10 瓶，订 2 箱就够了。" /></a>
</p>

<p align="center"><a href="https://open-yak.com/media/team.mp4">观看 32 秒英文团队协作短片</a></p>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/openyak/openyak/releases/download/v2.0.0-alpha.3/OpenYak-2.0.0-alpha.3-mac-arm64.dmg">下载 Mac 版</a> · <a href="#本地运行">本地运行</a> · <a href="docs/packaging.md">macOS 打包与安装</a> · <a href="docs/team-usage.zh-CN.md">使用指南</a> · <a href="CHANGELOG.md">更新记录</a>
</p>

**OpenYak 是一款在桌面上管理 Bot 团队的应用。** 给项目起个名字，就能和负责人对话。她可以按需组队、分派工作、安排独立验收，再把成果交回给你。秘书会提醒你哪些事需要拍板。

<p align="center"><img src="docs/images/team-lead.png" width="100%" alt="林岚交付牛奶补货计算器，独立验收通过。右侧显示两项工作已完成，底部可以继续迭代。" /></p>

<p align="center"><sub>v2.0.0-alpha.3 · Apple 芯片 Mac · macOS 13 或更高版本 · Codex CLI · 默认英文，支持简体中文 · <a href="LICENSE">Apache-2.0</a></sub></p>

## 一家咖啡店，三条消息，两版交付

新用户默认使用英文界面，项目负责人是 Maya，秘书是 Alex。在 **Settings → Language** 选择 **简体中文**，界面立即切换。语言切换会保留已有成员的姓名和历史消息。

第一次打开时直接告诉林岚你的需求。发送后会自动创建项目，秘书程悦也会加入。若提示登录，在浏览器完成登录后回来发送保留的原文。下面三条消息都发给林岚，在同一段对话里确认分工和交付方案。

**第一条，说明早班遇到的问题。**

> 我想少浪费牛奶，又怕不够卖。能帮我想个办法吗？

在这个示例里，林岚问起店里的用量，提议做个离线计算器，请周航核对补货算法、许宁独立验收。你可以先让她改方案，或点 **确认调整**，把分工和项目档案一起保存。点 **团队** 就能看到每个人向谁汇报。

![汇报树中，秘书和项目负责人向你汇报，开发与独立验收向负责人汇报](docs/images/team-tree.png)

<details>
<summary>查看首次组队和档案确认界面</summary>

![首次对话中的团队调整提案，包含两位新成员的职责和同步更新的项目档案](docs/images/team-plan.png)

</details>

**第二条，给出可以核验的例子。**

> 明天用 18 瓶，现有 7 瓶，留 4 瓶备用。每箱 6 瓶，该买几箱？做个网页算算。

核对负责人和复核人，点 **开始做**。还缺 15 瓶，整箱订货需要 **3 箱**。林岚在对话里交付离线网页。点 **预览** 改改库存，或点 **导出** 把文件交给早班同事。

**第三条，沿用上一版。**

> 新店也想用。只把店名换成「晴川咖啡」，其他都不动，原版也留着。

重开应用会回到上次的项目和默认联系人。通过聊天或只填名称创建的项目，下一次交办默认从最近一次可用的文件交付继续。两版各自保留，也可以在旧版上点 **从此版继续**。关联本机目录的项目默认从原目录开始。

<details>
<summary>查看同一段对话里保留的两个版本</summary>

![原店和新店各有一张已验收的交付卡，可以分别预览、导出或继续迭代](docs/images/team-revision.png)

</details>

[英文短片](brandkit/README.md#product-film)结合了实机录屏和插画演绎，最后由秘书 Alex 向老板汇报。上面的中文截图另行录制。演示脚本提供 Bot 回复和示例网页，应用实际执行分工、复核流程和版本保存。截图脚本会打开两版网页，检查库存足够、差一瓶和空输入等情况。[查看复现方法](docs/images/README.md)

## 跟团队开会

告诉秘书「明早九点开全员会」，在邀请卡上打开项目内置的 **日历**。也可以从成员聊天右上角直接拨号。会中可以点名、请大家轮流发言或打断回复。会后可以请秘书整理纪要，再找参会人私下核对。预约来电需要保持 OpenYak 运行。

私聊时按 **回车** 补充当前回复的要求，按 **Tab** 留到下一轮。点麦克风或按 **⌘⇧D** 开始听写，点波形预览转写。语音功能处于预览阶段，音频会发给 Codex Live 在线处理，需要麦克风授权和 Live 访问权限，会消耗账号额度。[查看操作指南](docs/team-usage.zh-CN.md#team-live-通话和会议预览)

## 日常只看需要你决定的事

- **问进度**。直接问林岚「还有什么没测过？」或打开 **待我决定** 处理需要你取舍的问题。提问本身不会改派工作。
- **定期汇报**。告诉程悦「让林岚每周一早上九点给我汇报」。确认安排后，周报会出现在林岚的对话里。定期汇报使用模型额度，初次问候和本地状态提醒不调用模型。
- **保留边界**。团队在独立副本里工作，不会自动覆盖源目录。已确认的项目档案由全员共享，请勿写入密钥或私人信息。对话保存在本机，模型请求仍会联网。

更多操作见[团队使用与恢复](docs/team-usage.zh-CN.md)、[权限和运行时](docs/team-runtimes.zh-CN.md)及[本机集成](docs/local-team-host.zh-CN.md)。

## 本地运行

[下载 Apple 芯片 Mac 版 DMG（macOS 13 或更高版本）](https://github.com/openyak/openyak/releases/download/v2.0.0-alpha.3/OpenYak-2.0.0-alpha.3-mac-arm64.dmg)，打开后将 OpenYak 拖入「应用程序」。[发布页](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.3)提供 ZIP 和 SHA-256 校验值。这是本地临时签名的预发布版，未经 Apple 公证。macOS 可能阻止打开下载的应用，也可[从源码构建](docs/packaging.md)。

安装包内置 Codex CLI，沿用本机登录，项目数据与开发版分开。

从源码运行需要 Node 26、Rust 1.90 或更高版本和 [Codex](https://github.com/openai/codex) 登录。可用 `mise install` 安装仓库指定的工具链。

```bash
git clone https://github.com/openyak/openyak.git
cd openyak
npm ci
npm run dev
```

`npm run dev` 会构建 Rust Core 并启动 Electron。需要隔离测试时，用 `OPENYAK_DATA_DIR="$(mktemp -d)" npm run dev` 启动。这个选项只隔离 OpenYak 数据，Codex 仍使用本机配置。

## 开发与贡献

[桌面端](app/) 使用 Electron 和 React，[核心服务](core/) 使用 Rust 和 SQLite。运行 `npm run check` 检查测试、类型和代码规范。欢迎带上复现步骤和期望结果[参与贡献](CONTRIBUTING.md)。

[架构](docs/architecture.md) · [通信协议](docs/core-protocol.md) · [原生运行时](docs/native-agent-runtime.md) · [品牌、截图与海报](brandkit/README.md)

v1 仍可在 [legacy/v1](https://github.com/openyak/openyak/tree/legacy/v1) 分支和 [v1.5.0 源码](https://github.com/openyak/openyak/tree/v1.5.0) 获取。
