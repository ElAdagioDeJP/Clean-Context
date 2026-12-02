# Context-Clean — Reglas Maestras Multi-Agente

Estas reglas aplican **siempre** a todo agente en **Antigravity, Claude Code y Codex** que opere con el MCP `context-clean`.

## 1. Inicio de Sesión y Lectura de Herencia
- Al iniciar una sesión en un proyecto, llama a `read_handoff` para verificar si existe un `.md` de herencia previo en `.agents/handoff/` (`LATEST.md`) y retomar desde el punto exacto.
- Consulta `get_config` si necesitas confirmar los límites vigentes (`orchestrator.maxContextPercent`, `worker.maxContextPercent`, `worker.model`).

## 2. Control Continuo de Contexto
- Llama a `get_context_status` al iniciar tareas complejas, antes de delegar subtareas y después de bloques grandes de edición o pruebas.
- En **OpenCode** el `%` es real y en vivo: `get_context_status` consulta la API local de OpenCode (`~/.local/state/opencode/service.json`) en lugar de esperar un archivo de statusline. No hace falta ningún hook.
- Respeta estrictamente el límite según tu rol:
  - **Modo Solo / Orquestador:** máximo `50%` por defecto (`orchestrator.maxContextPercent`).
  - **Worker:** máximo `25%` por defecto (`worker.maxContextPercent`).

## 3. Modo Solo vs. Modo Orquestador
- **Modo Solo:** si trabajas directamente sin delegar subtareas, aplica únicamente el control de contexto (`orchestrator.maxContextPercent`), la higiene de terminales y la generación de handoff `.md` al acercarte o llegar al umbral. **No** lances workers innecesarios.
- **Modo Orquestador:** cuando la tarea requiera paralelismo o delegación, coordina subtareas lanzando workers **exclusivamente** mediante `herdr_spawn` (usando el `worker.model` y `worker.kind` configurados). Monitorea con `herdr_status` y cierra cada worker terminado con `herdr_stop`. Vigila que ni el orquestador ni ningún worker supere su umbral.

## 4. Handoff e Higiene de Terminales (Obligatorio al Límite)
Cuando `get_context_status` devuelva `status: "warning"` (cerca del límite) o `status: "limit_reached"`:
1. **Detén nuevas tareas** inmediatamente; termina solo el paso atómico en curso si es seguro.
2. Si estás en **Modo Orquestador**, ejecuta `herdr_cleanup` para detectar y cerrar cualquier terminal huérfana, colgada o muerta.
3. Ejecuta `create_handoff` con:
   - `summary`: estado actual completo.
   - `decisions`: decisiones técnicas tomadas.
   - `filesTouched`: lista exacta de archivos modificados/creados.
   - `activeWorkers`: workers que queden activos (si aplica).
   - `nextStep`: instrucción exacta e inequívoca para que el siguiente agente continúe.
4. Informa al usuario que el handoff quedó guardado y la sesión está lista para relevarse limpiamente.
