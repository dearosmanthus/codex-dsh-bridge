# Codex DSH Bridge

A local collaboration bridge that hands suitable Codex tasks to **your own installed** DeepSeek Harness (DSH). Codex keeps the goal, decisions and acceptance; DSH runs the delegated piece in a new private SDK session. The bridge only owns process wiring, protocol and records — never a model.

> An independent community integration, not an official DeepSeek, Codex or vendor product, and not endorsed by one. This package ships **no** DSH, Electron, Node runtime, model weights or credentials.

## Quick start

Make DSH work on its own first. Full preparation, install strengths, updates, rollback, uninstall and privacy notes: **[docs/installation.md](docs/installation.md)**.

```sh
npm ci --ignore-scripts

# First copy and edit examples/config.example.json, then substitute YOUR_CONFIG.json

node bin/codex-dsh-bridge.mjs doctor --config "YOUR_CONFIG.json"
node bin/codex-dsh-bridge.mjs install --config "YOUR_CONFIG.json"          # preview only
node bin/codex-dsh-bridge.mjs install --config "YOUR_CONFIG.json" --apply  # write changes
```

`install` previews by default; `--apply` writes. Start a fresh Codex session afterwards, confirm the skill and MCP tools are loaded, and try one small read-only task.

## What you must provide

- **Node.js 22 or newer** — to run the bridge; this release was tested with 24.22.1.
- **DSH and its runtime** — the official install plus `config.executable` (Node/Electron) and `config.entrypoint` (official SDK entry) from that install.
- **Provider and model** — `defaultProvider` / `defaultModel` must exist in your own DSH `desktopConfig` (profile `llm-pi-ai` by default, overridable with `desktopProfileId`).
- **Credential reference** — `credentialsPath` stores only a location. Bridge code does not read the credential file contents; the DSH runtime uses them to authenticate. No real credentials are included in the release.

Relative paths resolve against the config file's directory; `~/` and `${HOME}` expand. A UTF-8 BOM is accepted, matching the installer. Optional fields: `workerRoutes` (exact `{provider, model}` allowlist, empty by default), `modelRoutingFile`, `maxConcurrentTasks`, `maxTokens`, `home`, `stateDir`. See [examples/config.example.json](examples/config.example.json).

## Commands

| Command | Purpose |
| --- | --- |
| `install --config FILE [--apply] [--with-global-rule] [--codex-home DIR] [--skills-dir DIR]` | Add MCP tools and the collaboration skill; optional global AGENTS rule |
| `uninstall [--codex-home DIR] [--apply]` | Remove only what this installer wrote |
| `doctor` | Check config, paths and routes; no SDK session or model request; may create the local state directory |
| `run REQUEST.json` | One delegation, kept alive until a terminal result |
| `status TASK_ID` | Read a saved task's state and result |
| `plan TASK_TYPE [root\|child]` | Show candidate routes and reasons for a task type |
| `feedback REVIEW.json` | Record an independently verified review |
| `serve` | Run as an MCP stdio server |

Runtime commands accept `--config FILE` or `DSH_BRIDGE_CONFIG`.

## Cost, data and limits

- Model calls use **your** provider and are billed to **your** account at its prices. No resale, no credits, no subsidy.
- Delegated prompts and necessary context are sent to that provider under its data policy. DSH handles authentication. Tool output may enter local logs; review logs before sharing.
- Task prompts, results and events default to `~/.codex-dsh-bridge/state/`, may contain project content, and stay local; they are not part of the release package.
- No mobile app, cloud sync or multi-device roaming, and no control over desktop conversations you already have open.
- `--with-global-rule` writes a delegation convention into the global `AGENTS.md`. It is guidance for the model, not an enforcement engine: simple questions, tiny edits and indivisible UI work can still stay with Codex.

## When the entrypoint lives inside app.asar

A packaged desktop DSH may keep the SDK entry inside `app.asar`, where plain Node `fs.stat` reports a false "missing". For such paths `doctor` asks the archive-aware runtime instead: the Electron executable you configured in `config.executable`, run in `ELECTRON_RUN_AS_NODE` mode, with a bounded timeout, no shell and no model request, queried about that exact member. The mere existence of `app.asar` is never treated as proof.

If the probe cannot give a trustworthy answer (not executable, timed out, unparseable output, or a runtime that is not Electron), `doctor` reports **unverified** and fails the check rather than claiming "missing" or "present". Plain files keep the ordinary `fs.stat` check.

## Tests and release check

```sh
npm test
node scripts/check-release.mjs
```

The release check is a file whitelist plus heuristic secret scanning; human review is still required.

On Windows, `powershell -File scripts/package.ps1` creates the source ZIP with per-file hashes. See [docs/verification.md](docs/verification.md) for evidence and untested platforms. The initial release is distributed as GitHub source and a Release ZIP, not an npm package.

## License

MITNC-1.0 — see [LICENSE](LICENSE). Third-party components, the official SDK protocol and the "no bundled runtime" statement: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
