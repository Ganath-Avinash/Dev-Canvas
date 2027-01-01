# Dev Canvas: UI and feature plan

Scope of this pass: a polished interface for the whole app, plus features that make the canvas useful to developers. The limiter, its tests and the experiment plan are untouched; every new realtime feature rides the existing `doc-op` and `presence` classes, so it also adds realistic load for the experiments.

## Design direction
One calm design system (CSS variables, light and dark), a left-rail workspace dashboard, and a slim top bar on the board. tldraw stays the canvas; we add custom developer shapes and our own chrome around it.

## Feature list and order

| # | Area | Feature | Where it lives |
|---|------|---------|----------------|
| 1 | Backend | Rename, star, duplicate, delete boards; `updatedAt` on every board | gateway REST + store |
| 2 | Backend | Version history: named checkpoints, restore | `board_versions` table |
| 3 | Backend | Share links with `view` or `edit` role, guest login, read-only enforced on the WebSocket | auth + rooms |
| 4 | UI | Redesigned sign-in, dashboard (search, sort, starred, cards, board menu, templates) | `apps/web` |
| 5 | UI | Board top bar: inline rename, connection pill, presence avatars (click to jump), share, export, history, chat | `apps/web` |
| 6 | Canvas | Developer shapes: code block (syntax highlight), Mermaid diagram, API endpoint card, DB table card, with a properties inspector | custom tldraw shapes |
| 7 | Canvas | Templates: architecture, sequence diagram, kanban, retro, ERD | template inserts |
| 8 | Collab | Board chat (in the Yjs doc), emoji reactions, follow a teammate | Yjs + awareness |
| 9 | Productivity | Command palette (Ctrl/Cmd+K), shortcuts sheet, dark mode, export PNG/SVG/JSON, import JSON | client |
| 10 | Quality | Unit tests (store, auth, read-only, tokenizer, templates), gateway tests, Playwright end-to-end with screenshots | tests |

## Out of scope for now
Real identity provider (dev login stays), comment threads pinned to shapes, AI features, mobile layout polish, thumbnails rendered server-side.

## Risks
- tldraw custom shapes across versions: pinned to tldraw 3.x.
- Mermaid is large: loaded lazily so the first paint stays fast.
- Read-only enforcement is in the gateway, not the client, so it cannot be bypassed from the browser.
