# Third-party notices / 第三方说明

This package is an independent community integration. It is **not** an official DeepSeek, Codex, OpenAI or model-vendor product, and it is not endorsed by any of them.

本包是独立社区集成，不是 DeepSeek、Codex、OpenAI 或任何模型厂商的官方产品，也未获其背书。

## No bundled runtime / 不打包运行时

This release contains source code, docs, examples and a skill only. It does **not** bundle or redistribute:

- DeepSeek Harness (DSH) itself, its SDK, or any `@deepseek-ai/*` package;
- Electron, Node.js, a desktop shell, or an `app.asar` archive;
- model weights, inference servers, or model accounts;
- API keys, tokens, credential files, DSH config files or task records;
- vendored copies of the npm dependencies below (they are installed by you from the public registry at the exact pinned versions).

本发布包只有源码、文档、示例和技能文件；DSH、SDK、Electron、Node、模型、凭据与依赖代码均不随包分发。

## Official DeepSeek Harness SDK / 官方 DSH SDK

The bridge speaks the official DSH SDK's **stdio JSON-RPC** server protocol and launches a runtime that you supply:

- `config.executable` — the Node/Electron executable from your own DSH installation;
- `config.entrypoint` — the official SDK entrypoint from that same installation;
- generated runtime patch `sdk.patch.yml` — uses the official profiles `credentials`, `llm-pi-ai`, `sdk-jsonrpc-server` and `approval`, and, only when you list exact `workerRoutes`, the official `@deepseek-ai/dsh-tool-subagent` tool. Those identifiers are *references resolved from your install*, not code shipped here.

The SDK is versioned by your DSH distribution; this package does not mirror, republish or pin it. See the [official SDK protocol](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md) and match the documentation to your installed version. Installation steps: [docs/installation.md](docs/installation.md).

本桥只使用**你自己安装**的官方 DSH SDK 及其 stdio JSON-RPC 协议；SDK 版本、路径与文档以你的安装为准，本包不镜像、不转售、不代管。

## Model Context Protocol

The MCP server and client sides use the official Model Context Protocol TypeScript SDK and follow the MCP specification:

- Specification: <https://modelcontextprotocol.io>
- SDK repository: <https://github.com/modelcontextprotocol/typescript-sdk>

Model Context Protocol is an open protocol; this package's use of it does not imply affiliation.

## Direct npm dependencies

Pinned in `package.json` and `package-lock.json`; installed by you, not vendored here.

| Package | Version | License | Upstream |
| --- | --- | --- | --- |
| `@modelcontextprotocol/sdk` | 1.32.1 | MIT | <https://www.npmjs.com/package/@modelcontextprotocol/sdk> |
| `yaml` | 2.9.1 | ISC | <https://www.npmjs.com/package/yaml> |
| `zod` | 4.6.5 | MIT | <https://www.npmjs.com/package/zod> |

Transitive dependencies are resolved by npm from the public registry and keep their own licenses; after `npm ci --ignore-scripts`, the authoritative texts are the `LICENSE` files inside `node_modules/<package>/`. A dependency's license does not extend to this project, and this project's MITNC-1.0 license does not extend to dependencies.

直接依赖的版本与许可证如上；传递依赖的许可证文本以安装后的 `node_modules` 内文件为准。

## DeepSeek Harness names / 名称说明

"DeepSeek", "DeepSeek Harness", "Codex" and other names are used only to describe interoperability with software you already have. All trademarks remain with their owners.

名称仅用于说明与你已安装软件的互操作性，商标归各自所有者。

## Your provider, your cost, your data / 提供方、费用与数据

Model calls are made against the provider and model you configure. Usage is billed by **that provider to your account** at its own prices; this project neither resells capacity nor includes credits. Delegated task content is sent to that provider and is subject to its data policy. The bridge references a credential file path; DSH reads credentials for authentication. Real credentials and task logs are not included in this release.

模型调用计入**你自己的**提供方账户，费用与数据处理规则由该提供方决定。桥接代码引用凭据路径，DSH 运行时负责认证；真实凭据与任务日志不随包发布。

## License / 许可证

This project's original code is licensed under MITNC-1.0 — see [LICENSE](LICENSE).
