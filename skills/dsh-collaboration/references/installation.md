# Installation reference

The preview-first installer replaces this reference in the installed skill with the local CLI and configuration locations. The distribution copy contains no personal paths.

From a source checkout, use `node bin/codex-dsh-bridge.mjs --help`. Runtime commands accept `--config FILE`, or the `DSH_BRIDGE_CONFIG` environment variable. The default configuration location is `~/.codex-dsh-bridge/config.json`.

MCP server name: `dsh_collaboration`. Tool discovery can prefix the names with the MCP server namespace. A new Codex session may be necessary to discover newly registered tools; ongoing tasks need not be stopped.
