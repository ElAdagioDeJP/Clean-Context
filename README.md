<p align="center">
  <img src="assets/clean-context-banner.jpg" alt="Clean-Context — Multi-Agent Context Control & Handoff" width="100%" />
</p>

# Clean-Context

[![Node.js](https://img.shields.io/badge/Node.js-22+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![npm](https://img.shields.io/npm/v/clean-context-mcp?logo=npm)](https://www.npmjs.com/package/clean-context-mcp)
[![MCP](https://img.shields.io/badge/MCP-Stdio%20Server-000000)](https://modelcontextprotocol.io/)
[![Clients](https://img.shields.io/badge/Clients-Antigravity%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20OpenCode-6366f1)](#instalación-rápida)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Sistema unificado multi-agente de **control de contexto**, **herencia (`handoff`)**, **modo Solo / Orquestador** y **gestión de workers con `herdr`** para **Antigravity (`agy`)**, **Claude Code**, **Codex** y **OpenCode**, construido sobre un único **Servidor MCP Local (Stdio)** en Node.js + TypeScript.

---

## Arquitectura

```text
Antigravity (Plugin)  ──┐
Claude Code           ──┤
Codex (config.toml)   ──┼──▶ MCP Stdio Local (dist/index.js)
OpenCode              ──┘       ├── Telemetría: ~/.clean-context/telemetry/*.json
                                ├── OpenCode:   API local en vivo (~/.local/state/opencode/service.json)
                                ├── Codex:      SQLite (~/.codex/state_5.sqlite)
                                ├── Config:     ~/.clean-context/config.json (+ .agents/clean-context.json)
                                ├── Workers:    herdr CLI + ~/.clean-context/workers.json
                                └── Handoff:    .agents/handoff/handoff-*.md + LATEST.md
```

### Herramientas MCP expuestas
| Herramienta | Propósito |
| :--- | :--- |
| `get_context_status` | Lee la telemetría de la sesión y compara `%` usado vs límite por rol. Devuelve `status`, `requiredAction` y `mustSpawnWorker`. |
| `get_config` / `update_config` | Lee o actualiza umbrales (`maxContextPercent`), modelos y `handoffDir` de forma global o por proyecto. |
| `herdr_spawn` | Divide un pane en `herdr` e inicia un worker con `worker.model` y `worker.kind`, inyectando `CLEAN_CONTEXT_ROLE=worker`. |
| `herdr_status` | Lista panes, agentes vivos en `herdr` y workers rastreados. |
| `herdr_stop` | Cierra limpiamente un worker por nombre o `paneId`. |
| `herdr_cleanup` | Detecta y cierra terminales huérfanas, colgadas o terminadas (`done`/`unknown`) con soporte `dryRun`. |
| `create_handoff` / `read_handoff` | Genera y lee los `.md` de herencia en `.agents/handoff/` con puntero `LATEST.md`. |

---

## Configuración por defecto (`config.default.json`)

```json
{
  "orchestrator": {
    "maxContextPercent": 50,
    "model": "claude-opus-4-5"
  },
  "worker": {
    "maxContextPercent": 25,
    "kind": "opencode",
    "model": "opencode-go/deepseek-v4.1-flash#max",
    "modelFlag": "-m"
  },
  "handoffDir": ".agents/handoff/",
  "telemetryDir": "~/.clean-context/telemetry/"
}
```

- **Modo Solo:** aplica `orchestrator.maxContextPercent` (50%), higiene de terminales y, al llegar al límite, exige crear un subagente con `herdr_spawn` antes del handoff.
- **Modo Orquestador:** delega subtareas exclusivamente con `herdr_spawn` usando `worker.model` y vigila que ni el orquestador (50%) ni los workers (25%) superen su límite.

### Al llegar al límite
Si `get_context_status` devuelve `status: "limit_reached"` y `mustSpawnWorker: true` (roles `solo`/`orchestrator`), el agente **debe** crear un subagente con `herdr_spawn` usando `worker.model` y un `prompt` con el siguiente paso exacto. Después ejecuta `create_handoff` y cierra la sesión. Si Herdr no está disponible, hace el handoff y se releva en una sesión nueva.

---

## Instalar

```bash
npx clean-context-mcp@latest install
```

Un solo comando configura **Antigravity, Claude Code, Codex y OpenCode**: MCP, reglas, statusline y telemetría. No hace falta clonar ni compilar.

En **Claude Code** también puedes instalarlo como plugin:

```text
/plugin marketplace add ElAdagioDeJP/Clean-Context
/plugin install clean-context@eladagiodejp
```

En **Codex** el repo trae su propio marketplace (`.agents/plugins/marketplace.json`) con el plugin `clean-context` (`plugins/clean-context/.codex-plugin/plugin.json` + skill + MCP): añades el repo como marketplace local y lo instalas desde el explorador de plugins de la app. En CLI, el camino soportado sigue siendo `npx clean-context-mcp@latest install` (registra el MCP en `~/.codex/config.toml`).

En **Antigravity** y **OpenCode** no hay marketplace: el instalador registra MCP + reglas automáticamente (`npx clean-context-mcp@latest install`), que es todo lo que el servidor necesita. En OpenCode el `%` se lee en vivo de su API local, sin plugin JS ni hooks.

O conectar solo el MCP en cualquier cliente:

```json
{
  "mcpServers": {
    "clean-context": {
      "command": "npx",
      "args": ["-y", "clean-context-mcp@latest"]
    }
  }
}
```

Publicado en npm como `clean-context-mcp` y en el MCP Registry oficial como `io.github.ElAdagioDeJP/clean-context`.

## Instalación rápida (desarrollo)

Requiere pnpm 10+ (`corepack enable pnpm` si no lo tienes).

```bash
pnpm install
pnpm run build
pnpm run install-global
```

`pnpm run install-global` (`scripts/install.mjs`) realiza backups con timestamp antes de modificar archivos y configura automáticamente:
1. **Antigravity:** instala el plugin en `~/.gemini/config/plugins/clean-context/` (`plugin.json`, `mcp_config.json`, `rules/AGENTS.md`) y conecta `~/.gemini/antigravity-cli/statusline.js`.
2. **Claude Code:** registra `clean-context` en `~/.claude.json`, añade las reglas en `~/.claude/CLAUDE.md` y conecta `~/.claude/statusline.js`.
3. **Codex:** registra `[mcp_servers.clean-context]` en `~/.codex/config.toml` y añade las reglas en `~/.codex/AGENTS.md`.
4. **OpenCode:** registra `clean-context` en `~/.config/opencode/opencode.jsonc`.

También puedes usar el plugin o `.mcp.json` directamente por proyecto copiando `plugins/clean-context/`, `AGENTS.md`, `CLAUDE.md` y `.mcp.json`.

### OpenCode (bridge en vivo)

`install`/`install-global` configura OpenCode automáticamente. Si prefieres hacerlo a mano:

```jsonc
// ~/.config/opencode/opencode.jsonc
"mcp": {
  "servers": {
    "clean-context": {
      "type": "local",
      "command": ["npx", "-y", "clean-context-mcp@latest"],
      "protocol": "legacy"
    }
  }
}
```

Y la telemetría: OpenCode no escribe un archivo de statusline, pero `src/opencode.ts` lee su API local en vivo. `get_context_status` descubre el servicio en `~/.local/state/opencode/service.json` (url + password), resuelve la sesión por `cwd` y calcula el mismo número que muestra la TUI:

```text
contexto usado = tokens.input + tokens.cache.read   (último mensaje assistant cerrado)
           %   = usado / model.limit.context * 100
```

Verificado contra la barra de OpenCode: `182.7K (18%)` → `182.7K / 1,000,000`. Si OpenCode no está corriendo o no hay sesión para ese `cwd`, cae a las fuentes por archivo (Antigravity, Codex) como siempre.

---

## Pruebas

```bash
pnpm test
```

Ejecuta la suite end-to-end (`tests/run-tests.mjs`):
- Generación de telemetría desde `statusline.js`
- Conexión MCP stdio real (`@modelcontextprotocol/sdk`)
- Validación de umbrales `orchestrator` vs `worker`
- Creación y lectura de handoff en `.agents/handoff/`
- Consultas y ciclo real `split` + `herdr_stop` contra el servidor `herdr` activo

La suite es hermética: no toca tus `statusline.js` reales ni escribe handoffs en el repo (todo va a un directorio temporal), y las pruebas en vivo de `herdr` se omiten si el servidor no está corriendo. Además verifica que la versión y las copias de assets estén sincronizadas: `pnpm sync-assets` propaga la versión de `package.json` a todos los manifiestos (`server.json`, plugins de Claude/Codex, `src/index.ts`) y sincroniza `AGENTS.md` y la skill dentro de `plugins/clean-context/` desde sus fuentes raíz. Corre automáticamente en `prepack`, antes de publicar.
