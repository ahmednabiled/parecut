# Parecut Web Frontend

Single-page application for Parecut, built with React 19, TypeScript, Vite 8, Tailwind CSS v4, and TanStack Query.

## Development

Start the FastAPI backend on port `8000` (from the repository root), then run the Vite dev server:

```bash
npm install
npm run dev
```

Vite proxies `/api/*` requests to `http://127.0.0.1:8000` (see `vite.config.ts`).

## Scripts

- `npm run dev` — start the Vite dev server on `http://localhost:5173`
- `npm run build` — typecheck and build the production bundle into `web/dist/` (served by FastAPI)
- `npm run typecheck` — run `tsc --noEmit`
- `npm test` — run Vitest unit and component tests
- `npm run lint` — run Oxlint
- `npm run preview` — preview the built `web/dist/` bundle

## Structure

- `src/pages/` — route views (`Landing`, `Login`, `Register`, `Dashboard`, `NewJob`, `JobEditor`, `Settings`)
- `src/components/editor/` — timeline, waveform lanes, caption viewer, and effect inspector
- `src/hooks/` — SSE job events (`useJobEvents`) and Web Audio multi-track playback (`useTimelineAudio`)
- `src/lib/` — effect definitions/presets, caption chunking & SRT export, credit estimation, formatting
- `src/api/` — typed API client and response schemas
