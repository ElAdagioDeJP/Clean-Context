---
name: clean-context
description: Controla el presupuesto de contexto de la sesión, crea handoffs y obliga a crear un subagente al llegar al límite. Úsala al iniciar tareas complejas, antes de delegar subtareas y después de bloques grandes de edición o pruebas.
---

# Clean-Context

- Llama a `get_context_status` al iniciar tareas complejas, antes de delegar subtareas y después de bloques grandes de edición o pruebas.
- `warning`: termina solo el paso atómico en curso y prepara el handoff; no inicies trabajo nuevo.
- `limit_reached` con `mustSpawnWorker: true` (roles `solo`/`orchestrator`): crea un subagente con `herdr_spawn` usando `worker.model` y un `prompt` con el siguiente paso exacto. No es opcional. Después ejecuta `create_handoff` y cierra la sesión.
- `limit_reached` como `worker`: detente, resume tu progreso y sal limpiamente.
- Al empezar una sesión nueva, usa `read_handoff` para retomar desde `LATEST.md`.
