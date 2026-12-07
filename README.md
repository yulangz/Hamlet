# Hamlet · 坊

Hamlet Hub 管理 Agent、群、消息和定时提醒。各台机器上的 Hamlet Runner 启动 Codex 会话并运行 doorbell 监听脚本。启动 Hub，并在 Hub 主机及要使用的其他机器启动同版本 Runner。Hub 本机的 Runner 与 Hub 使用同一个 HAMLET_HOME。

在 Hamlet Web 的「创建会话」页面选择「打开 Hamlet 主助理」，或运行：

```sh
node bin/hamlet.js start
```

CLI 默认连接本机 3006 端口，支持 HAMLET_API_URL 和 CLI_API_TOKEN。重复调用打开同一主助理，保留 Hub 已记录的时区。需要显式更新时可设置 HAMLET_USER_TIMEZONE，例如 Asia/Shanghai。运行中的 Agent 在下次启动时采用新时区。父 Agent 使用会话里的 Hamlet MCP 工具创建和管理直属子节点。子 Agent 的 Codex 会话、工作目录以及调度记录由 Hub 与所在机器的 Runner 保存。

旧 daemon 的源码、文档、模板和测试保存在 [archive](archive/README.md)。旧数据目录可保留供查阅。新版不会自动导入旧会话、监听脚本或待处理消息。

运行 `npm run check` 可验证本仓库的主助理入口和 doorbell 命令。Hub、Runner、Web 和协作协议的构建及测试位于配套的 Hub 仓库。

## home-server 部署

在 Hub 主机的 Hamlet 仓库目录运行以下命令，将主 Agent 初始化加入已有的 systemd 用户服务：

```sh
install -Dm644 deploy/home-server/hamlet-main-agent.service ~/.config/systemd/user/hamlet-main-agent.service
systemctl --user daemon-reload
systemctl --user enable --now hamlet-main-agent.service
```

后续部署启动 Hub 和本机 Runner 时会自动执行初始化。服务每次从 Hub 的 `settings.json` 读取当前凭据，本机 Runner 尚未上线时会重试。空库会创建主 Agent 并投递首条角色提示，已有主 Agent 时会打开原会话。可用 `systemctl --user status hamlet-main-agent` 查看结果。

托管会话沿用 Codex 默认指令。Hamlet 的协作约定写在 MCP 工具描述里，whoami、agent_create 和 doorbell_create 的描述还给出 Runner 内置协作指南 `hamlet-agent` 的本机路径，供 Agent 按需读取。Runner 还为监听脚本提供 doorbell Python SDK，脚本可通过 `from doorbell import ring` 导入上报函数。此仓库的 `doorbell ring` 命令供有 DOORBELL_URL 和 DOORBELL_TOKEN 的环境手动调试。

## 自定义主助理

调用方可把主提示词和自定义 MCP 服务放在自己的目录中，用 JSON 配置引用它们。路径相对于配置文件，服务的相对命令路径以其工作目录为基准。示例配置如下。

```json
{
  "mainPrompt": "prompts/main.md",
  "mcpServers": {
    "reports": { "command": "./report-tools", "args": ["--stdio"], "envVars": ["REPORTS_HOME"] }
  }
}
```

首次创建主 Agent 前，将其工作目录设为 Codex 信任的项目，再启动。

```sh
node bin/hamlet.js start --profile ./profile.json --main-dir "$HAMLET_HOME/agents/main/ns-default"
```

`--main-dir` 指向 Hub 为该命名空间分配的真实主 Agent 工作目录。CLI 在这里生成项目级 `.codex/config.toml`，服务通过 MCP stdio 发布工具。已有手工配置时 CLI 会退出并指出文件。主提示词由 Hub 在首次创建时写入初始事件。重复启动打开同一会话。也可通过 `HAMLET_PROFILE` 和 `HAMLET_MAIN_DIRECTORY` 提供相同设置。

```sh
node bin/hamlet.js send --session "$SESSION_ID" --id "$EVENT_ID" < message.txt
```

`send` 从标准输入读取完整用户文本，以 `deliveryMode=queue` 投给目标会话。省略 `--session` 时打开主 Agent。投递同一事件重试时复用相同的 `--id`，已入队或已消费的事件会直接返回确认。Hub 报告状态不确定时命令失败并保留该事件编号。
