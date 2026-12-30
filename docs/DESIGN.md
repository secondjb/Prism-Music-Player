# Prism Music Player — UI Design System & Frontend Guidelines

> **Audience**: AI Agents and UI Contributors. Consult this before creating or modifying any component, modal, tooltip, or view in `prism-windows/src/`.

---

## 1. Visual System & Surfaces

- **Outer Frame**: `#09090d` recessed shell with a silky multi-stop ambient album-art bleed (`--color-stop-1`..`--color-stop-4` over a prebaked `110px` blur). Do **not** add film grain overlays.
- **Lifted Workspace (`<main>`) & Floating Dock (`BottomBar`)**: `rounded-2xl bg-white/[0.03] border border-white/[0.045]` (dock `0.05`). **Never** put `backdrop-blur` on full-screen `<main>` or `BottomBar`—the ambient backdrop is already pre-blurred, and live blur at 4K degrades GPU performance.
- **Modals, Popovers, Dropdowns & Floating Queue**: Always use `.prism-modal-surface` (`src/App.css`)—`0.96`-opacity `--color-stop-1`-tinted frosted glass with `blur(16px)` and a themed hairline border so underlying text never bleeds through.
- **Open-Canvas Layouts**: On detail and settings views (Album/Artist detail, Settings, Companion Sync), avoid nested opaque dark cards. Separate sections with hairline dividers (`border-white/[0.06]`) and whitespace.

---

## 2. Color & Accent Rules

- **Single Accent Token**: Always use **`--color-stop-1`** (`text-accent`, `bg-accent`, or `color-mix(in srgb, var(--color-stop-1, #6366f1) ...)`) for active states, buttons, icons, sliders, focus rings, and indicators.
- **No Secondary or Hardcoded Accents**: **Never** use `--color-stop-2` or hardcoded `indigo-*` / `blue-*` / `sky-*` / `purple-*` classes for standard UI controls—they clash across album-art palettes.
- **Semantic Status**: Use muted neutral (`text-zinc-500`) for offline/disconnected states. Reserve green (`text-emerald-400`) strictly for live connected status.

---

## 3. Typography (Offline Bundled)

- **Local Font Stack**: Bundled offline in `public/fonts/` to match Prism Android (`Type.kt`):
  - **Rubik** (`--font-display`) for headings (`h1`–`h5`).
  - **Plus Jakarta Sans** (`--font-sans`) for body text, controls, and labels.
- **Tabular Numerals**: Always apply `tabular-nums` to track indices, durations, bitrates, counts, and stats.
- **Restraint**: Avoid generic template chrome—no all-caps eyebrows like `NAVIGATION`, and no filler modal subtitles. Keep only copy that adds value.

---

## 4. Reusable Components & Hooks

Prefer reusing these primitives over rebuilding ad-hoc widgets:

| Primitive | Path | Purpose & Usage |
| :--- | :--- | :--- |
| `TrackTableView` | `src/components/TrackTableView.tsx` | Zero-dep fixed-height virtualized track table (16 columns, live 60fps resize, pointer column resize, drag reorder, multi-select, portaled context menu). Reuse via `<TrackList>` or `<TrackTableView hideControls autoHeight />`. |
| `CollectionToolbar` | `src/components/common/CollectionToolbar.tsx` | Unified summary, portaled `.prism-modal-surface` Sort dropdown (click-twice Asc/Desc toggle), and `Grid \| List \| Grouped` view switcher. |
| `MediaTile` | `src/components/common/MediaTile.tsx` | `React.memo` borderless tile (`circle` / `square`) with unclipped hover Play button. |
| `SearchableSelect` | `src/components/ui/SearchableSelect.tsx` | Portaled frosted searchable dropdown supporting single and multi-select (`multiple` stays open on toggle) with viewport flip. |
| `GlobalTooltipHost` | `src/components/ui/GlobalTooltipHost.tsx` | Mounted once in `App.tsx`. Intercepts HTML `title` attributes and SVG `<title>` children app-wide to render instant (non-sliding), viewport-clamped Prism tooltips. |
| `useListeningStats` | `src/hooks/useListeningStats.ts` | Module-cached $O(N)$ stats hook with silent refresh (`isRefreshing`) and automatic RAM eviction when minimized. |
| UI Primitives | `src/components/ui/*` | Owned `@base-ui/react` + Tailwind v4 components (`Button`, `IconButton`, `Input`, `Switch`, `Slider`, `Dialog`, `Tooltip`, `Badge`, etc.). Never add `@mui/*` or `@revolist/*`. |

---

## 5. Hard-Won Gotchas (Read Before Editing UI)

- **Tooltips**: Never rely on native browser tooltips. Let `GlobalTooltipHost` handle `[title]` and SVG `<title>`, or use `data-prism-tooltip="..."` directly on SVG elements. Never animate tooltip `left` position (causes slide-in lag).
- **Scrollbars**: Use `.custom-scrollbar` (`::-webkit-scrollbar` rules only). **Never** add standard `scrollbar-width` or `scrollbar-color`—Chromium 121+/WebView2 overrides webkit rules and renders native Windows up/down arrows.
- **Sticky Translucent Headers**: Never place a translucent `sticky top-0` header *inside* a scrollable container (scrolled content bleeds through). Place fixed headers *outside and above* the `overflow-y-auto` region.
- **Portals for Menus & Dropdowns**: Always render context menus and dropdowns via `createPortal(..., document.body)` so parent stacking contexts or `overflow` rules never clip or offset them.
- **Inline-Block Baseline Struts**: In flex rows (e.g., sub-artist under a track title), use `block leading-tight` instead of `inline-block` to avoid extra baseline offset.
- **Sliders & Drag Performance**: Use zero CSS `transition-*` on dragged tracks/thumbs. Commit store or IPC mutations only on pointer release (`onPointerUp`), not per drag pixel.
- **Large Lists & RAM**: Virtualize fixed-height grids and tables (`ArtistsGrid`, `AlbumGrid`, `TrackTableView`), cap `QueueDrawer` lists (`slice(0, 100)`), and unmount overlays / evict caches when `isMinimized` is true.
- **Frameless Titlebar (`decorations: false`)**: Keep `data-tauri-drag-region` on `<header>` and blur focused inputs on header `mousedown` outside the input wrapper. Keep bottom-dock popovers (`Queue`, `Sleep Timer`, `Audio Output`) mutually exclusive.
