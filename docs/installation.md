# 安装、更新与卸载

这个包把 Codex 的任务交给你自己的 DeepSeek Harness（DSH），使用你配置的模型服务。它不包含 DSH、模型账户或密钥。先让 DSH 本身能够完成一个任务，再接入这个桥。

## 准备自己的配置

把发布包解压到准备长期保留的位置，进入该目录，运行：

```sh
npm ci --ignore-scripts
```

复制 `examples/config.example.json` 到自己的配置目录，按示例填写 DSH 可执行文件、SDK 入口、已有提供方配置、凭据文件路径，以及默认提供方和模型。示例中的路径和模型名需要替换。

配置只引用凭据位置，不要粘贴 API 密钥。SDK 入口必须来自你安装的官方 DSH 版本；桌面版打包方式和路径可能随版本变化。相对路径以配置文件所在目录为基准。

以下命令中的 `YOUR_CONFIG.json` 代表你刚准备的文件，路径有空格时保留引号。

```sh
node bin/codex-dsh-bridge.mjs doctor --config "YOUR_CONFIG.json"
```

`doctor` 检查配置和可用路由，不发送模型请求。所有必要检查通过后，再试一次小型只读任务。模型请求的费用与数据处理规则由你选择的提供方决定。

## 两种安装强度

默认安装 MCP 工具与协作技能，让 Codex 在适用任务中调用 DSH：

```sh
node bin/codex-dsh-bridge.mjs install --config "YOUR_CONFIG.json"
node bin/codex-dsh-bridge.mjs install --config "YOUR_CONFIG.json" --apply
```

第一条只预览将修改的文件，第二条才写入。安装位置默认是 `~/.codex/config.toml` 和 `~/.agents/skills/dsh-collaboration/`。`CODEX_HOME`、`--codex-home` 与 `--skills-dir` 可指定其他位置。

如果希望每个加载全局规则的 Codex 会话都先读 DSH 技能，并在有合适独立工作时实际委派，使用：

```sh
node bin/codex-dsh-bridge.mjs install --config "YOUR_CONFIG.json" --with-global-rule
node bin/codex-dsh-bridge.mjs install --config "YOUR_CONFIG.json" --with-global-rule --apply
```

这会额外在全局 `AGENTS.md` 中写入有明确标记的工作规则。它是模型执行的工作约定，不是强制拦截器；简单问答、小改动和无法拆开的界面操作仍可由 Codex 直接处理。它不会同步到手机或云端 ChatGPT，也不要求为了生效中断正在执行的任务。新开会话检查技能与 MCP 工具是否已经加载。

## 已经安装过 DSH 桥时

安装器遇到同名但不归自己管理的 MCP 或技能会停止，保留原文件。先比较两套配置，或用独立测试目录验收；不要为了安装这个包删除正在工作的版本。

若有 `AGENTS.override.md`，先决定规则应该放在哪一层，再启用全局选项。已有旧版 DSH 全局规则时，也需要人工合并，避免叠加两套要求。

更新时把新包放到固定位置，预览并重新安装。再次安装会保留原来的自定义技能位置和全局规则选项。若你编辑过安装器管理的技能文件，更新会暂停，先保留并合并自己的修改。

## 回退与卸载

安装和卸载有改动时，原文件会备份在 Codex 配置目录的 `backups/codex-dsh-bridge/` 下，清单记录每个文件的原位置。卸载优先于整份恢复，因为卸载保留安装后新增的其他设置。

```sh
node bin/codex-dsh-bridge.mjs uninstall
node bin/codex-dsh-bridge.mjs uninstall --apply
```

卸载只移除本安装器的 MCP 区块、可选全局规则、记录过的技能文件与安装收据。DSH 本体、凭据、任务结果和其他配置均保留。不停止任何正在运行的 DSH 或 Codex 任务。

如果最初指定了 `--codex-home`，卸载时也要指定它。保留发布包目录直到卸载完成，因为 MCP 的启动命令引用该目录。

## 记录与隐私

任务提示、结果和事件记录默认保存在 `~/.codex-dsh-bridge/state/`，可能包含项目内容。它们留在本机，不属于发布包。执行委派时，必要任务上下文会发送给你配置的模型提供方；只交接当前工作需要的材料。

发布前运行 `node scripts/check-release.mjs`。检查采用文件白名单和常见敏感信息模式，仍需人工复核；不要把整个工作目录直接上传。
