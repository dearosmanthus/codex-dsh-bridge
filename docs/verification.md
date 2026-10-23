# 本地发布验收 · 0.1.0

验证日期：2026-10-23。环境：Windows、Node.js 24.22.1，以及一套已能工作的本机 DSH 桌面安装。本页记录 GitHub 首次发布前的本地验收；没有发布 npm 包。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 自动化回归 | PASS，67 项 | 路由、完成判据、隔离取消、配置、安装/卸载、CLI → MCP |
| 技能格式校验 | PASS | 官方技能校验脚本通过；不等于所有模型都会主动调用 |
| 真实 DSH 根任务与原生子任务 | PASS | 一个根任务委派一个子任务读取测试 CSV，返回 `TOTAL=33 ROWS=3` |
| 真实任务收尾 | PASS | 根任务 `completed`；子任务 `ok` 且 `stopReason=completed`；独占运行时退出码 0 |
| 桌面归档内 SDK 入口 | PASS | 通过配置中的 Electron 检查实际 `app.asar` 成员；没有只凭容器存在就放行 |
| 依赖审计 | PASS | 本次 `npm audit --omit=dev` 返回 0 条已知漏洞；仅代表查询时的注册表数据 |
| 发布文件检查 | PASS | 显式文件白名单、常见敏感模式检查及人工路径检查 |
| macOS / Linux 实机运行 | NOT RUN | 使用可移植路径与 Node API，但没有在这些系统启动真实 DSH |
| 他人账户首次安装 | NOT RUN | 安装器使用隔离用户目录测试；尚无外部用户验收 |

安装器测试覆盖默认预览、幂等安装、自定义路径、可选全局规则、冲突提示、备份、保留用户后续修改及卸载保留运行数据。测试没有修改现用 Codex 或 DSH 配置。

真实调用测试的宿主检查器起初把子任务的成功字段误写为 `status=completed`。按实际 SDK 的 `status=ok` 加 `stopReason=completed` 重新核对原始任务记录后通过；没有改写任务记录，也没有把模型自报当作运行成功。

## 重新验证

```sh
npm ci --ignore-scripts
npm test
node scripts/check-release.mjs
```

实际连通性需要自己的 DSH 和模型账户：先运行 `doctor --config YOUR_CONFIG.json`，再发一项小型只读任务，检查根任务、全部已跟踪子任务和运行时退出状态。

Windows 可运行 `powershell -File scripts/package.ps1` 生成仅含白名单文件的 ZIP。重复执行不会覆盖同名归档；用 `-OutputDirectory` 指定新的输出目录。ZIP 包含逐文件 SHA256 清单。

原始运行记录留在开发机的发布包外，避免将账户路径、模型路由和项目上下文带给其他用户。
