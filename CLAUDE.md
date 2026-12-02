# CLAUDE.md

@AGENTS.md

## Integración en Claude Code
- Las herramientas de control de contexto y workers están expuestas por el servidor MCP `clean-context` (`.mcp.json` a nivel de proyecto o `~/.claude.json` global).
- Usa siempre las herramientas MCP `get_context_status`, `get_config`, `update_config`, `herdr_spawn`, `herdr_status`, `herdr_stop`, `herdr_cleanup`, `create_handoff` y `read_handoff`.
