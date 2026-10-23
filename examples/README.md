# 示例

## `config.example.json`

复制到用户目录后替换每个占位值：

```text
~/.codex-dsh-bridge/config.json
```

要点：

- `executable`、`entrypoint` 指向**已经安装好的官方 DSH**，不是本仓库自带的可执行文件。
- `desktopConfig` 是官方 DSH 桌面端的 YAML 配置；`credentialsPath` 是已有凭据文件。本桥只引用路径，不读取或复制凭据内容。
- `defaultProvider` / `defaultModel` 必须能在 `desktopConfig` 的 `llm-pi-ai` profile（或你配置的 `desktopProfileId`）里找到。
- `workerRoutes` 默认空。只有在这里精确列出的 `{provider, model}` 才会生成子代理路由工具；不要为了“通用”而放开整个 provider 目录。
- 相对路径按配置文件所在目录解析；`~/` 与 `${HOME}` 会展开。省略 `home` / `stateDir` 时，运行数据默认落在 `~/.codex-dsh-bridge/` 下。
- 省略 `modelRoutingFile` 时，会按 `defaultProvider/defaultModel` 生成六类任务共用的中性单路由策略。

## `model-routing.example.json`

这是可选的显式路由策略示例，不是本机能力排名。只有确实需要按任务类别区分路线时才配置；配置后通过 `modelRoutingFile` 指向它。

- `version` 必须为 `1`。
- 每个 `profiles[]` 条目必须是精确的 `provider` + `model`，且都能在 `desktopConfig` 中找到。
- `tasks` 的候选必须引用已定义的 profile id；未知、重复或缺失引用会被拒绝。
- 若要让子代理也能使用某条路线，还需把该精确路线加入 `workerRoutes`，否则子角色不会得到对应的路由工具。
- 反馈记录写入 `stateDir/feedback/`，每个任务最多一条；它只用于后续推荐，不代表运行时成功。
