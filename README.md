# 鲸语 Whale Talk

鲸语 Whale Talk is a minimal desktop chat app built with **Tauri 2** and **React**, powered by the [DeepSeek Responses API](https://api-docs.deepseek.com/guides/responses_api). It focuses on the server-side `web_search` tool, streaming output, and a small desktop pet. The first version targets Linux only.

## Features

- DeepSeek Responses API streaming (SSE) with incremental Markdown rendering
- Chain-of-thought (CoT) display with three collapse modes: always collapsed, collapse after done (default), or always expanded
- Custom system prompt template with `$model` and `$date` placeholders; frozen into each session at creation time, so later edits to the template never change an existing chat's behaviour
- Per-session model selector (currently `deepseek-v4-flash`) and reasoning effort (`none` / `low` / `high` / `max`); a new chat inherits the model, reasoning effort, and web search setting of the currently open chat
- Per-session web search toggle using the built-in `web_search` tool only — no other tools and no system access
- Sessions and messages persisted in SQLite with full-text search (titles + message bodies, Chinese/English)
- Automatic title summarization after the first reply, plus a manual "Generate title" button
- Deleting a chat that already has messages asks for confirmation first; empty chats are removed immediately
- Appearance: light / dark / follow-system themes built on a shared design-token palette
- Background: built-in gradient presets, with independent opacity and blur controls
- Font family (any CSS `font-family` value) and a font-size scale (80%–150%) applied across the whole UI
- Syntax-highlighted code blocks (highlight.js) that follow the theme, with a language label and copy button
- One-click message copy and message timestamps; sidebar chats sorted by the user's most recent message and grouped by Today / Yesterday / Previous 7 days / Earlier
- Streaming can be stopped at any time, keeping whatever was already generated
- Auto-scroll follows new output only while the view is near the bottom; scrolling up to read earlier text is never interrupted, and a "scroll to bottom" button reappears the moment it is needed
- API key stored in the system Secret Service via [oo7](https://crates.io/crates/oo7) (GNOME Keyring / KWallet)
- i18n: Simplified Chinese and English, with `README.zh-CN.md`
- Desktop pet: frameless, transparent, always-on-top window; draggable; click toggles the main window (currently disabled)

## Project layout

```text
whale-talk/
├── frontend/                 # React + TypeScript + Vite UI
│   ├── index.html            # Main window
│   ├── pet.html              # Desktop pet window
│   └── src/
│       ├── pages/            # Chat / Settings
│       ├── components/       # Sidebar, message, markdown, search
│       ├── stores/           # App store and stream handling
│       ├── styles/           # Design tokens and layered stylesheets
│       ├── lib/              # Theme, background, font, system prompt, time, clipboard helpers
│       ├── i18n/             # en / zh-CN resources
│       └── assets/pet.png    # Temporary pet image
├── backend/                  # Tauri 2 host + Rust backend
│   ├── src/main.rs           # Commands, windows, pet hit region
│   ├── tauri.conf.json
│   └── crates/whale-core/    # API client, SSE, SQLite, secrets, titles
├── Cargo.toml                # Cargo workspace
└── pnpm-workspace.yaml       # pnpm workspace
```

## Prerequisites (Linux)

- Rust 1.85+ (tested with 1.97)
- Node.js 20+ and pnpm 9+
- Tauri 2 Linux system dependencies: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `build-essential`
- A Secret Service provider such as GNOME Keyring or KWallet

## Getting started

```bash
pnpm install
pnpm dev            # runs cargo tauri dev from the workspace root
```

Only the main window opens now (the desktop pet is temporarily disabled). Open **Settings** to save your DeepSeek API key, then start a new chat.

## Appearance

Open **Settings → Appearance** to adjust:

- **Theme**: light / dark / follow system
- **Background**: Aurora, Dusk, Ocean, Mono, or None (flat theme colour)
- **Background opacity** (0–100%): lower values fade the background and keep text crisp
- **Background blur** (0–40px): softens background detail. The blur is applied to a dedicated background layer, so UI text is never blurred

> Note: "follow system" relies on the webview seeing the desktop's dark preference (`prefers-color-scheme`). Some Linux desktops never report it, in which case the app falls back to light; pick light or dark explicitly if needed.

> Note: translucent panels add a `backdrop-filter` glass effect where supported. Older WebKitGTK builds may ignore that property; panel base colours already guarantee text contrast, so the only loss is the glass look.

## General settings

Open **Settings → General** to adjust:

- **Collapse reasoning**: always collapsed / collapse after done (default) / always expanded. New replies follow this mode while streaming, and it is re-applied the moment a reply finishes regardless of how the reasoning block was toggled mid-stream. All three modes still allow collapsing or expanding an individual message by hand.
- **Custom system prompt**: a template sent as the top-level `instructions` field on every request in a chat. Supports `$model` (the chat's model) and `$date` (today's date) placeholders. Leaving it empty uses the built-in default template. The rendered text is frozen into a chat when it is created, so editing the template later never changes an existing chat; a small banner at the top of the message list shows the prompt actually in effect for that chat.
- **Font**: any CSS `font-family` value (leave empty for the system default) and a font-size scale from 80% to 150%, applied to the whole UI.

## API usage

- Endpoint: `https://api.deepseek.com/responses`
- Default model: `deepseek-v4-flash`
- The API key is never returned to the frontend. It is stored only in the system Secret Service.
- When web search is enabled for a session, the request includes `tools: [{ "type": "web_search" }]`. No function calls, file access, or other tools are used.

## Building

```bash
pnpm build          # frontend type-check + Vite build
pnpm --dir frontend test   # frontend unit tests (Vitest)
cd backend
cargo test --workspace
cargo clippy --workspace -- -D warnings
cargo tauri build   # produces deb / AppImage bundles
```

## Desktop pet

> Note: the desktop pet is currently disabled. To re-enable it, restore the `pet` window entry under `app.windows` in `backend/tauri.conf.json` and keep `"pet"` in `windows` in `backend/capabilities/default.json`.

The current pet uses `frontend/src/assets/pet.png`. The image already has an alpha channel, so the pet window uses it directly as the clickable region without background keying.

To change the pet image later, replace `frontend/src/assets/pet.png` (or use a transparent WebP as `pet.webp`). The flood-fill path is used automatically only when the image has no transparent pixels.

> Note: per-pixel click-through on native Wayland depends on compositor support. If the GDK input-shape call is a no-op, the pet falls back to a rectangular hit area inside the 180×180 window.

> Note: the app runs natively on Wayland. Always-on-top uses GTK's keep-above hint; whether it is honored depends on the compositor.

## Data storage

- SQLite database: Tauri app data directory (`~/.local/share/io.github.jmjoy.whale-talk/whale-talk.db` on typical Linux setups)
- API key: system Secret Service, attributes `app=whale-talk`, `key=deepseek_api_key`

## Permission scope

On top of the existing window permissions, this version adds:

- `clipboard-manager:allow-write-text` — clipboard text writes only (for copying messages)

## License

MIT
