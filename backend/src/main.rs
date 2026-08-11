use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
use tokio::task::AbortHandle;
use whale_core::api::{self, ChatConfig};
use whale_core::db::{
    AppSettings, ChatMessage, Database, HistoryEntry, PET_SCALE_MAX, PET_SCALE_MIN, SearchResult,
    Session,
};
use whale_core::{SecretStore, titles};

const APP_ID: &str = "io.github.jmjoy.whale-talk";

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum StreamEvent {
    MessageStarted {
        message: ChatMessage,
    },
    ReasoningDelta {
        message_id: String,
        delta: String,
    },
    TextDelta {
        message_id: String,
        delta: String,
    },
    SearchStatus {
        status: String,
    },
    Done {
        message: ChatMessage,
    },
    Error {
        message_id: String,
        message: String,
    },
    SessionUpdated {
        session: Session,
    },
    /// Emitted after a user message was edited: everything after that message
    /// (inclusive of the old reply) has been discarded from the database, so
    /// the frontend should truncate its list at that message.
    MessagesTruncated {
        after_message_id: String,
    },
}

/// Last known main-window geometry. Fields are filled in independently by
/// move/resize events, so each one is optional until both are observed.
#[derive(Debug, Clone, Copy, Default)]
struct MainWindowGeometry {
    x: Option<i32>,
    y: Option<i32>,
    width: Option<u32>,
    height: Option<u32>,
}

impl MainWindowGeometry {
    fn complete(self) -> Option<(i32, i32, u32, u32)> {
        Some((self.x?, self.y?, self.width?, self.height?))
    }
}

/// Persists the main window's position and size after the user stops moving
/// or resizing it. Writes are debounced so dragging/resizing doesn't spam the
/// database, and the latest value is also flushed on close/quit.
#[derive(Clone)]
struct MainWindowGeometrySaver {
    app: tauri::AppHandle,
    generation: Arc<AtomicU64>,
    latest: Arc<Mutex<Option<MainWindowGeometry>>>,
    /// Set while a saved geometry is being applied at startup. Startup
    /// move/resize events are cached in `latest` but not written back to the
    /// database, so they cannot overwrite the restored values.
    restoring: Arc<AtomicBool>,
}

impl MainWindowGeometrySaver {
    fn new(app: tauri::AppHandle) -> Self {
        Self {
            app,
            generation: Arc::new(AtomicU64::new(0)),
            latest: Arc::new(Mutex::new(None)),
            restoring: Arc::new(AtomicBool::new(false)),
        }
    }

    fn current(&self) -> MainWindowGeometry {
        self.latest.lock().unwrap().unwrap_or_default()
    }

    fn update(&self, geometry: MainWindowGeometry) {
        *self.latest.lock().unwrap() = Some(geometry);
        if self.restoring.load(Ordering::Relaxed) {
            return;
        }
        if geometry.complete().is_some() {
            self.schedule(geometry);
        }
    }

    /// Marks the startup restore as in progress so move/resize events fired
    /// while restoring don't schedule a database write.
    fn begin_restore(&self) {
        self.restoring.store(true, Ordering::Relaxed);
    }

    /// Clears the restore flag after a short grace period, long enough for the
    /// initial events triggered by `set_size`/`set_position` to settle.
    fn finish_restore(&self) {
        let restoring = self.restoring.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            restoring.store(false, Ordering::Relaxed);
        });
    }

    fn schedule(&self, geometry: MainWindowGeometry) {
        let generation = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let app = self.app.clone();
        let shared_generation = self.generation.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            // Only the last scheduled write survives a burst of events.
            if shared_generation.load(Ordering::Relaxed) == generation {
                save_main_window_geometry(&app, geometry).await;
            }
        });
    }

    /// Flushes the most recent geometry synchronously, for paths where the
    /// debounced task may not get a chance to run (window close, app quit).
    fn save_latest(&self) {
        let Some(geometry) = *self.latest.lock().unwrap() else {
            return;
        };
        if geometry.complete().is_none() {
            return;
        }
        let app = self.app.clone();
        tauri::async_runtime::block_on(async move {
            save_main_window_geometry(&app, geometry).await;
        });
    }
}

async fn save_main_window_geometry(app: &tauri::AppHandle, geometry: MainWindowGeometry) {
    let Some((x, y, width, height)) = geometry.complete() else {
        return;
    };
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let db = state.db.clone();
    let _ = db.set_setting("window_width", &width.to_string()).await;
    let _ = db.set_setting("window_height", &height.to_string()).await;
    if position_persistable() {
        let _ = db.set_setting("window_x", &x.to_string()).await;
        let _ = db.set_setting("window_y", &y.to_string()).await;
    }
}

/// Whether the session is a native Wayland one. An explicit GDK_BACKEND wins
/// (e.g. `x11` selects XWayland), otherwise fall back to WAYLAND_DISPLAY /
/// XDG_SESSION_TYPE. Non-Linux platforms never report Wayland.
fn is_wayland_session() -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Ok(backend) = std::env::var("GDK_BACKEND") {
            backend
                .split(',')
                .any(|choice| choice.eq_ignore_ascii_case("wayland"))
        } else {
            std::env::var_os("WAYLAND_DISPLAY").is_some()
                || std::env::var("XDG_SESSION_TYPE")
                    .map(|session| session.eq_ignore_ascii_case("wayland"))
                    .unwrap_or(false)
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Whether the compositor exposes real global window positions. Wayland
/// clients cannot read or set them (COSMIC reports 0,0), so persisting x/y is
/// meaningless there; size is unaffected.
fn position_persistable() -> bool {
    !is_wayland_session()
}

/// Applies the saved geometry on startup, skipping positions that ended up
/// off-screen (e.g. after a monitor was disconnected).
fn restore_main_window_geometry(app: &tauri::AppHandle, settings: &AppSettings) {
    let Some(main) = app.get_webview_window("main") else {
        return;
    };

    if let (Some(w), Some(h)) = (settings.window_width, settings.window_height)
        && (200..=10_000).contains(&w)
        && (200..=10_000).contains(&h)
    {
        let _ = main.set_size(PhysicalSize::new(w as u32, h as u32));
    }

    if position_persistable()
        && let (Some(x), Some(y)) = (settings.window_x, settings.window_y)
    {
        let x = x as i32;
        let y = y as i32;
        let (window_w, window_h) = match (settings.window_width, settings.window_height) {
            (Some(w), Some(h)) if (200..=10_000).contains(&w) && (200..=10_000).contains(&h) => {
                (w as i32, h as i32)
            }
            _ => {
                let size = main.inner_size().unwrap_or(PhysicalSize::new(980, 680));
                (size.width as i32, size.height as i32)
            }
        };
        let on_screen = app.available_monitors().map(|monitors| {
            monitors.iter().any(|monitor| {
                let origin = monitor.position();
                let monitor_size = monitor.size();
                let left = x.max(origin.x);
                let right = (x + window_w).min(origin.x + monitor_size.width as i32);
                let top = y.max(origin.y);
                let bottom = (y + window_h).min(origin.y + monitor_size.height as i32);
                right - left >= 100 && bottom - top >= 50
            })
        });
        if on_screen.unwrap_or(true) {
            let _ = main.set_position(PhysicalPosition::new(x, y));
        }
    }
}

/// Restores the main window's saved geometry once the window is ready, instead
/// of during `.setup()` where the underlying GTK window isn't realized yet and
/// size/position calls are silently ignored.
fn window_geometry_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("whale-window-geometry")
        .on_window_ready(|window| {
            if window.label() != "main" {
                return;
            }
            let Some(state) = window.app_handle().try_state::<AppState>() else {
                return;
            };
            state.geometry_saver.begin_restore();
            restore_main_window_geometry(window.app_handle(), &state.settings);
            state.geometry_saver.finish_restore();
        })
        .build()
}

struct AppState {
    db: Arc<Database>,
    secrets: Arc<SecretStore>,
    http: reqwest::Client,
    generations: GenerationRegistry,
    geometry_saver: MainWindowGeometrySaver,
    /// Settings snapshot taken at startup, used by the window-ready restore.
    settings: AppSettings,
    /// Live mirror of the `pet_enabled` setting, readable synchronously by the
    /// tray menu. Kept in sync by `set_pet_enabled`.
    pet_enabled: Arc<AtomicBool>,
    /// Blank "new chat" sessions that only exist in memory. They are promoted
    /// to the database on their first message, and at most one may exist.
    ephemeral_sessions: Arc<Mutex<HashMap<String, Session>>>,
}

/// Creates a blank in-memory session, reusing the existing one if present, so
/// at most one blank session can be open at a time.
fn create_ephemeral_session(
    ephemeral: &Mutex<HashMap<String, Session>>,
    model: &str,
    reasoning_effort: &str,
    web_search_enabled: bool,
    system_prompt: &str,
) -> Result<Session, String> {
    let mut map = ephemeral.lock().unwrap();
    if let Some(existing) = map.values().next() {
        return Ok(existing.clone());
    }
    let session = whale_core::db::new_blank_session(
        model,
        reasoning_effort,
        web_search_enabled,
        system_prompt,
    )
    .map_err(|e| e.to_string())?;
    map.insert(session.id.clone(), session.clone());
    Ok(session)
}

/// Returns a persisted session, promoting an ephemeral blank session to the
/// database when its first message is about to be stored.
async fn promote_ephemeral_session(
    db: &Database,
    ephemeral: &Mutex<HashMap<String, Session>>,
    session_id: &str,
) -> Result<Session, String> {
    match db.get_session(session_id).await {
        Ok(Some(session)) => return Ok(session),
        Ok(None) => {}
        Err(error) => return Err(error.to_string()),
    }
    let session = ephemeral.lock().unwrap().remove(session_id);
    let Some(session) = session else {
        return Err("session not found".to_string());
    };
    db.insert_session(&session)
        .await
        .map_err(|e| e.to_string())?;
    Ok(session)
}

/// Abort handles for in-flight streaming tasks, keyed by session id.
///
/// Guarded by a std mutex: every critical section is a single map operation and
/// never spans an await point.
#[derive(Default)]
struct GenerationRegistry {
    inner: Mutex<HashMap<String, AbortHandle>>,
}

impl GenerationRegistry {
    fn register(&self, session_id: &str, handle: AbortHandle) -> GenerationGuard<'_> {
        if let Ok(mut map) = self.inner.lock() {
            map.insert(session_id.to_string(), handle);
        }
        GenerationGuard {
            registry: self,
            session_id: session_id.to_string(),
        }
    }

    fn take(&self, session_id: &str) -> Option<AbortHandle> {
        self.inner.lock().ok()?.remove(session_id)
    }

    #[cfg(test)]
    fn contains(&self, session_id: &str) -> bool {
        self.inner
            .lock()
            .map(|map| map.contains_key(session_id))
            .unwrap_or(false)
    }
}

/// Removes the abort handle when `send_message` returns, on any path.
struct GenerationGuard<'a> {
    registry: &'a GenerationRegistry,
    session_id: String,
}

impl Drop for GenerationGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.registry.inner.lock() {
            map.remove(&self.session_id);
        }
    }
}

#[cfg(target_os = "linux")]
struct WhaleTray {
    app: tauri::AppHandle,
}

/// Handle of the running tray service, used to refresh the menu (e.g. to
/// show/hide the pet item) after its state changes.
#[cfg(target_os = "linux")]
static TRAY_HANDLE: std::sync::OnceLock<ksni::Handle<WhaleTray>> = std::sync::OnceLock::new();

#[cfg(target_os = "linux")]
static TRAY_ICONS: std::sync::OnceLock<Vec<ksni::Icon>> = std::sync::OnceLock::new();

#[cfg(target_os = "linux")]
fn tray_icon_pixmap() -> &'static [ksni::Icon] {
    TRAY_ICONS
        .get_or_init(|| {
            let Ok(image) = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png"))
            else {
                return Vec::new();
            };
            let rgba = image.rgba();
            let mut data = Vec::with_capacity(rgba.len());
            // StatusNotifierItem expects ARGB32 in network byte order:
            // memory order is A, R, G, B per pixel.
            for pixel in rgba.chunks_exact(4) {
                data.extend_from_slice(&[pixel[3], pixel[0], pixel[1], pixel[2]]);
            }
            vec![ksni::Icon {
                width: image.width() as i32,
                height: image.height() as i32,
                data,
            }]
        })
        .as_slice()
}

#[cfg(target_os = "linux")]
impl ksni::Tray for WhaleTray {
    fn id(&self) -> String {
        APP_ID.into()
    }

    fn title(&self) -> String {
        "鲸语 Whale Talk".into()
    }

    fn icon_name(&self) -> String {
        // Must match the icon filename the bundle installs into
        // /usr/share/icons/hicolor/*/apps/, which is derived from
        // `productName` in tauri.conf.json. The bundled pixmap is the
        // fallback for shells that ignore the theme icon.
        "whale-talk".into()
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        tray_icon_pixmap().to_vec()
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        show_main_window(&self.app);
    }

    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        use ksni::menu::StandardItem;

        let show = self.app.clone();
        let settings = self.app.clone();
        let quit = self.app.clone();
        let pet = self.app.clone();
        let pet_enabled = self
            .app
            .try_state::<AppState>()
            .map(|state| state.pet_enabled.load(Ordering::Relaxed))
            .unwrap_or(false);

        let mut items = vec![
            StandardItem {
                label: "显示".into(),
                icon_name: "go-home".into(),
                activate: Box::new(move |_tray: &mut Self| show_main_window(&show)),
                ..Default::default()
            }
            .into(),
            StandardItem {
                label: "设置".into(),
                icon_name: "preferences-system".into(),
                activate: Box::new(move |_tray: &mut Self| {
                    show_main_window(&settings);
                    let _ = settings.emit("show-settings", ());
                }),
                ..Default::default()
            }
            .into(),
        ];

        // Shown only while the desktop pet is enabled; activating it toggles
        // the pet off again.
        if pet_enabled {
            items.push(
                StandardItem {
                    label: "显示宠物".into(),
                    icon_name: "preferences-desktop".into(),
                    activate: Box::new(move |_tray: &mut Self| {
                        toggle_pet_from_tray(&pet);
                        if let Some(handle) = TRAY_HANDLE.get() {
                            handle.update(|_| {});
                        }
                    }),
                    ..Default::default()
                }
                .into(),
            );
        }

        items.push(
            StandardItem {
                label: "退出".into(),
                icon_name: "application-exit".into(),
                activate: Box::new(move |_tray: &mut Self| {
                    if let Some(state) = quit.try_state::<AppState>() {
                        state.geometry_saver.save_latest();
                    }
                    quit.exit(0);
                }),
                ..Default::default()
            }
            .into(),
        );

        items
    }
}

/// Toggles the desktop pet from the tray menu: disables it when currently on
/// (destroying the window), or creates it when off. `pet_enabled` is mirrored
/// in `AppState` so the menu's show/hide decision stays in sync.
#[cfg(target_os = "linux")]
fn toggle_pet_from_tray(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let next = !state.pet_enabled.load(Ordering::Relaxed);
    state.pet_enabled.store(next, Ordering::Relaxed);
    drop(
        state
            .db
            .set_setting("pet_enabled", if next { "true" } else { "false" }),
    );
    if next {
        let settings = tauri::async_runtime::block_on(state.db.get_settings());
        if let Ok(settings) = settings
            && let Err(error) = ensure_pet_window(app, &settings)
        {
            eprintln!("[tray] failed to create pet window: {error}");
        }
    } else if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.destroy();
    }
}

#[cfg(target_os = "linux")]
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.set_always_on_top(true);
    }
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let _ = main.show();
    let _ = main.unminimize();
    let _ = main.set_focus();
}

/// Pet window edge length in physical pixels for a given scale percentage.
/// The base is 180 logical pixels; the backend and the pet frontend must
/// agree on this number, so it is derived from the saved setting and applied
/// on the backend side only.
fn pet_window_size(pet_scale: i64) -> f64 {
    180.0 * (pet_scale.clamp(PET_SCALE_MIN, PET_SCALE_MAX) as f64 / 100.0)
}

/// Creates the desktop-pet window if it does not exist yet. Idempotent so the
/// settings toggle can call it freely. The window is a borderless, transparent
/// 180x180 square pinned above other windows; its previous position is
/// restored on X11 (persisted drag positions are meaningless on Wayland), and
/// future drags are saved back to the database.
fn ensure_pet_window(app: &tauri::AppHandle, settings: &AppSettings) -> Result<(), String> {
    if app.get_webview_window("pet").is_some() {
        return Ok(());
    }
    let pet_size = pet_window_size(settings.pet_scale);
    let mut builder = WebviewWindowBuilder::new(app, "pet", WebviewUrl::App("pet.html".into()))
        .inner_size(pet_size, pet_size)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(true);
    if position_persistable()
        && let (Some(x), Some(y)) = (settings.pet_x, settings.pet_y)
    {
        builder = builder.position(x as f64, y as f64);
    }
    let pet = builder.build().map_err(|e| e.to_string())?;

    let app_handle = app.clone();
    pet.on_window_event(move |event| {
        if let WindowEvent::Moved(position) = event {
            if !position_persistable() {
                return;
            }
            let app = app_handle.clone();
            let x = position.x;
            let y = position.y;
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app.try_state::<AppState>() {
                    let _ = state.db.set_setting("pet_x", &x.to_string()).await;
                    let _ = state.db.set_setting("pet_y", &y.to_string()).await;
                }
            });
        }
    });
    Ok(())
}

fn main() {
    #[cfg(target_os = "linux")]
    {
        // Wayland 下 fcitx5 经合成器 input-method 协议显示候选框，GTK_IM_MODULE
        // 额外驱动 on-the-spot 预编辑导致候选框闪烁（如 COSMIC）。在 GTK 初始化
        // 前 unset，让 GTK 回落到内置输入法，fcitx5 功能不受影响。
        // Safety: 此时尚未产生任何线程、GTK 也未初始化，单线程修改环境变量是
        // sound 的。
        if is_wayland_session() {
            unsafe {
                std::env::remove_var("GTK_IM_MODULE");
            }
        }

        // GTK 3 uses prgname as the Wayland app_id and as the X11 WM_CLASS
        // instance name. Matching it to the identifier lets desktop shells
        // (GNOME/COSMIC) associate the window with our .desktop file and show
        // the correct taskbar icon instead of the generic one.
        gtk::glib::set_prgname(Some(APP_ID));
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(window_geometry_plugin())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let db = Database::open(&data_dir.join("whale-talk.db"))?;
            let settings = tauri::async_runtime::block_on(db.get_settings())?;
            let secrets = tauri::async_runtime::block_on(SecretStore::new())?;

            let geometry_saver = MainWindowGeometrySaver::new(app.handle().clone());
            // Set before the event loop can deliver any move/resize events, so
            // the initial window map can't schedule a write of the default
            // geometry. The window-ready callback clears it after restoring.
            geometry_saver.begin_restore();
            // Safety net: if the window-ready callback never runs, don't leave
            // saving disabled for the whole session.
            let fallback = geometry_saver.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(3_000)).await;
                fallback.restoring.store(false, Ordering::Relaxed);
            });

            app.manage(AppState {
                db: Arc::new(db),
                secrets: Arc::new(secrets),
                http: reqwest::Client::new(),
                generations: GenerationRegistry::default(),
                geometry_saver: geometry_saver.clone(),
                settings: settings.clone(),
                pet_enabled: Arc::new(AtomicBool::new(settings.pet_enabled)),
                ephemeral_sessions: Arc::new(Mutex::new(HashMap::new())),
            });

            #[cfg(target_os = "linux")]
            {
                let tray = WhaleTray {
                    app: app.handle().clone(),
                };
                let tray_service = ksni::TrayService::new(tray);
                let _ = TRAY_HANDLE.set(tray_service.handle());
                tray_service.spawn();
            }

            if settings.pet_enabled {
                ensure_pet_window(app.handle(), &settings)?;
            }

            let app_handle = app.handle().clone();
            if let Some(main) = app.get_webview_window("main") {
                let geometry_saver = geometry_saver.clone();
                main.on_window_event(move |event| {
                    match event {
                        WindowEvent::Moved(position) => {
                            // A maximized window's size/position are the
                            // monitor's, not the user's chosen geometry, so
                            // they must not overwrite the saved normal state.
                            if app_handle
                                .get_webview_window("main")
                                .is_some_and(|win| win.is_maximized().unwrap_or(false))
                            {
                                return;
                            }
                            let mut geometry = geometry_saver.current();
                            geometry.x = Some(position.x);
                            geometry.y = Some(position.y);
                            geometry_saver.update(geometry);
                        }
                        WindowEvent::Resized(size) => {
                            if app_handle
                                .get_webview_window("main")
                                .is_some_and(|win| win.is_maximized().unwrap_or(false))
                            {
                                return;
                            }
                            let mut geometry = geometry_saver.current();
                            geometry.width = Some(size.width);
                            geometry.height = Some(size.height);
                            geometry_saver.update(geometry);
                        }
                        WindowEvent::CloseRequested { api, .. } => {
                            api.prevent_close();
                            geometry_saver.save_latest();
                            if let Some(win) = app_handle.get_webview_window("main") {
                                let _ = win.hide();
                            }
                        }
                        _ => {}
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_sessions,
            create_session,
            delete_session,
            rename_session,
            update_session_config,
            get_messages,
            search,
            summarize_title,
            send_message,
            edit_message,
            stop_generation,
            get_settings,
            set_setting,
            get_system_locale,
            get_api_key_status,
            set_api_key,
            clear_api_key,
            toggle_main_window,
            set_pet_enabled,
            set_pet_hit_region,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running 鲸语 Whale Talk");
}

#[tauri::command]
async fn get_sessions(state: State<'_, AppState>) -> Result<Vec<Session>, String> {
    state.db.list_sessions().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn create_session(
    state: State<'_, AppState>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    web_search_enabled: Option<bool>,
    system_prompt: Option<String>,
) -> Result<Session, String> {
    let model = model.unwrap_or_else(|| "deepseek-v4-flash".into());
    let effort = reasoning_effort.unwrap_or_else(|| "high".into());
    let web = web_search_enabled.unwrap_or(false);
    let prompt = system_prompt.unwrap_or_default();

    create_ephemeral_session(&state.ephemeral_sessions, &model, &effort, web, &prompt)
}

#[tauri::command]
async fn delete_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.ephemeral_sessions.lock().unwrap().remove(&session_id);
    state
        .db
        .delete_session(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn rename_session(
    state: State<'_, AppState>,
    session_id: String,
    title: String,
) -> Result<Session, String> {
    {
        let mut ephemeral = state.ephemeral_sessions.lock().unwrap();
        if let Some(session) = ephemeral.get_mut(&session_id) {
            session.title = title.trim().to_string();
            return Ok(session.clone());
        }
    }
    state
        .db
        .rename_session(&session_id, title.trim())
        .await
        .map_err(|e| e.to_string())?;
    state
        .db
        .get_session(&session_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "session not found".to_string())
}

#[tauri::command]
async fn update_session_config(
    state: State<'_, AppState>,
    session_id: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
    web_search_enabled: Option<bool>,
) -> Result<Session, String> {
    {
        let mut ephemeral = state.ephemeral_sessions.lock().unwrap();
        if let Some(session) = ephemeral.get_mut(&session_id) {
            if let Some(model) = model.as_deref() {
                session.model = model.to_string();
            }
            if let Some(effort) = reasoning_effort.as_deref() {
                whale_core::db::validate_effort(effort).map_err(|e| e.to_string())?;
                session.reasoning_effort = effort.to_string();
            }
            if let Some(web) = web_search_enabled {
                session.web_search_enabled = web;
            }
            return Ok(session.clone());
        }
    }
    state
        .db
        .update_session_config(
            &session_id,
            model.as_deref(),
            reasoning_effort.as_deref(),
            web_search_enabled,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_messages(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<ChatMessage>, String> {
    state
        .db
        .get_messages(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<SearchResult>, String> {
    state.db.search(&query).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn summarize_title(
    state: State<'_, AppState>,
    session_id: String,
    language: String,
) -> Result<Session, String> {
    let session = match state.db.get_session(&session_id).await {
        Ok(Some(session)) => session,
        Ok(None) => state
            .ephemeral_sessions
            .lock()
            .unwrap()
            .get(&session_id)
            .cloned()
            .ok_or_else(|| "session not found".to_string())?,
        Err(error) => return Err(error.to_string()),
    };
    let history = state
        .db
        .get_input_history(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    // A blank session has nothing to summarize yet.
    if history.is_empty() {
        return Ok(session);
    }
    let api_base_url = state
        .db
        .get_settings()
        .await
        .map_err(|e| e.to_string())?
        .api_base_url;
    let title = titles::summarize(
        &state.http,
        &state.secrets,
        &api_base_url,
        &session.model,
        &language,
        &history,
    )
    .await
    .map_err(|e| e.to_string())?;
    if title.is_empty() {
        return Ok(session);
    }
    state
        .db
        .rename_session(&session_id, &title)
        .await
        .map_err(|e| e.to_string())?;
    state
        .db
        .get_session(&session_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "session not found".to_string())
}

#[tauri::command]
async fn send_message(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
    language: String,
    on_event: tauri::ipc::Channel<StreamEvent>,
) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("message must not be empty".into());
    }
    let api_key = state
        .secrets
        .get_api_key()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no api key configured".to_string())?;
    let api_base_url = state
        .db
        .get_settings()
        .await
        .map_err(|e| e.to_string())?
        .api_base_url;

    let session =
        promote_ephemeral_session(&state.db, &state.ephemeral_sessions, &session_id).await?;
    let should_auto_title = session.title.is_empty();

    let user_message = state
        .db
        .insert_user_message(&session_id, text)
        .await
        .map_err(|e| e.to_string())?;
    let _ = on_event.send(StreamEvent::MessageStarted {
        message: user_message,
    });

    let history = state
        .db
        .get_input_history(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    let input = build_input(&history);
    let assistant = state
        .db
        .insert_assistant_message(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = on_event.send(StreamEvent::MessageStarted {
        message: assistant.clone(),
    });

    let config = ChatConfig {
        model: session.model.clone(),
        reasoning_effort: session.reasoning_effort.clone(),
        web_search: session.web_search_enabled,
        instructions: if session.system_prompt.is_empty() {
            None
        } else {
            Some(session.system_prompt.clone())
        },
    };

    run_stream_pipeline(
        &state,
        StreamPipeline {
            session_id,
            assistant,
            api_key,
            api_base_url,
            config,
            input,
            language,
            should_auto_title,
        },
        &on_event,
    )
    .await
}

/// Everything `run_stream_pipeline` needs to run one streamed generation and
/// persist its outcome. Bundled into one value to keep the call sites tidy.
struct StreamPipeline {
    session_id: String,
    assistant: whale_core::db::ChatMessage,
    api_key: String,
    api_base_url: String,
    config: ChatConfig,
    input: Vec<Value>,
    language: String,
    should_auto_title: bool,
}

/// Runs the streamed chat generation for `assistant` and persists its
/// outcome, forwarding deltas to the frontend. Returns `Ok(())` whether the
/// stream finished normally, was stopped, or failed (failures are persisted
/// and reported as a `StreamEvent::Error`); only infrastructure errors bubble
/// up. Shared by `send_message` and `edit_message`.
async fn run_stream_pipeline(
    state: &AppState,
    params: StreamPipeline,
    on_event: &tauri::ipc::Channel<StreamEvent>,
) -> Result<(), String> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let client = state.http.clone();
    let key = params.api_key.clone();
    let base_url_for_task = params.api_base_url.clone();
    let config_for_task = params.config.clone();
    let stream_task = tokio::spawn(async move {
        api::stream_chat(
            &client,
            &key,
            &base_url_for_task,
            &config_for_task,
            &params.input,
            tx,
        )
        .await
    });
    // Dropped on every exit path, so a finished stream never leaves a stale
    // abort handle behind.
    let _generation = state
        .generations
        .register(&params.session_id, stream_task.abort_handle());

    let mut content = String::new();
    let mut reasoning = String::new();
    let mut search_items: Vec<Value> = Vec::new();
    let mut completed = false;
    let mut failed_message: Option<String> = None;

    while let Some(event) = rx.recv().await {
        match event {
            api::ApiEvent::ReasoningDelta(delta) => {
                reasoning.push_str(&delta);
                let _ = on_event.send(StreamEvent::ReasoningDelta {
                    message_id: params.assistant.id.clone(),
                    delta,
                });
            }
            api::ApiEvent::TextDelta(delta) => {
                content.push_str(&delta);
                let _ = on_event.send(StreamEvent::TextDelta {
                    message_id: params.assistant.id.clone(),
                    delta,
                });
            }
            api::ApiEvent::SearchStatus(status) => {
                let _ = on_event.send(StreamEvent::SearchStatus { status });
            }
            api::ApiEvent::Completed(output) => {
                completed = true;
                search_items = extract_search_items(&output);
            }
            api::ApiEvent::Failed(message) => {
                failed_message = Some(message);
            }
        }
        if !content.is_empty() || !reasoning.is_empty() {
            let _ = state
                .db
                .update_assistant_stream(&params.assistant.id, &content, &reasoning)
                .await;
        }
    }

    // A cancelled task means the user pressed stop. Keep whatever was streamed
    // so far and finish the message normally instead of surfacing an error.
    let stream_result = match stream_task.await {
        Ok(result) => Some(result),
        Err(join_error) if join_error.is_cancelled() => None,
        Err(join_error) => return Err(join_error.to_string()),
    };

    if let Some(message) = failed_message {
        let _ = state
            .db
            .fail_assistant_message(&params.assistant.id, &message)
            .await;
        let _ = on_event.send(StreamEvent::Error {
            message_id: params.assistant.id.clone(),
            message,
        });
        return Ok(());
    }

    if let Some(Err(error)) = stream_result
        && !completed
    {
        let _ = state
            .db
            .fail_assistant_message(&params.assistant.id, &error.to_string())
            .await;
        let _ = on_event.send(StreamEvent::Error {
            message_id: params.assistant.id.clone(),
            message: error.to_string(),
        });
        return Ok(());
    }

    let message = state
        .db
        .complete_assistant_message(&params.assistant.id, &content, &reasoning, search_items)
        .await
        .map_err(|e| e.to_string())?;
    let _ = on_event.send(StreamEvent::Done { message });

    if params.should_auto_title
        && let Ok(title) = titles::summarize(
            &state.http,
            &state.secrets,
            &params.api_base_url,
            &params.config.model,
            &params.language,
            &state
                .db
                .get_input_history(&params.session_id)
                .await
                .unwrap_or_default(),
        )
        .await
        && !title.is_empty()
        && state
            .db
            .rename_session(&params.session_id, &title)
            .await
            .is_ok()
        && let Ok(Some(session)) = state.db.get_session(&params.session_id).await
    {
        let _ = on_event.send(StreamEvent::SessionUpdated { session });
    }

    Ok(())
}

/// Edits a persisted user message: rewrites its content, discards every
/// message after it, and re-runs the AI against the updated history. Editing
/// to the same content is a no-op.
#[tauri::command]
async fn edit_message(
    state: State<'_, AppState>,
    message_id: String,
    text: String,
    language: String,
    on_event: tauri::ipc::Channel<StreamEvent>,
) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("message must not be empty".into());
    }
    let api_key = state
        .secrets
        .get_api_key()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no api key configured".to_string())?;
    let api_base_url = state
        .db
        .get_settings()
        .await
        .map_err(|e| e.to_string())?
        .api_base_url;

    let message = state
        .db
        .get_message(&message_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "message not found".to_string())?;
    if message.role != "user" {
        return Err("only user messages can be edited".into());
    }
    // Nothing to discard or re-request when the content is unchanged.
    if message.content.trim() == text {
        return Ok(());
    }
    let session_id = message.session_id.clone();

    // Guard against a stale in-flight generation for this session before
    // rewriting the history underneath it. The frontend already blocks editing
    // while streaming, so this is purely defensive.
    if let Some(handle) = state.generations.take(&session_id) {
        handle.abort();
    }

    // A user message can only exist for a persisted session, so promote is a
    // no-op here; kept for symmetry with send_message.
    let session =
        promote_ephemeral_session(&state.db, &state.ephemeral_sessions, &session_id).await?;
    let should_auto_title = session.title.is_empty();

    state
        .db
        .update_user_message(&message_id, text)
        .await
        .map_err(|e| e.to_string())?;
    state
        .db
        .delete_messages_after(&session_id, message.seq)
        .await
        .map_err(|e| e.to_string())?;
    state
        .db
        .touch_session(&session_id, message.created_at)
        .await
        .map_err(|e| e.to_string())?;

    // Drop everything after the edited message on the frontend, then resend
    // the edited message itself so the UI list mirrors the database.
    let _ = on_event.send(StreamEvent::MessagesTruncated {
        after_message_id: message_id.clone(),
    });
    if let Some(updated) = state
        .db
        .get_message(&message_id)
        .await
        .map_err(|e| e.to_string())?
    {
        let _ = on_event.send(StreamEvent::MessageStarted { message: updated });
    }

    let history = state
        .db
        .get_input_history(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    let input = build_input(&history);
    let assistant = state
        .db
        .insert_assistant_message(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = on_event.send(StreamEvent::MessageStarted {
        message: assistant.clone(),
    });

    let config = ChatConfig {
        model: session.model.clone(),
        reasoning_effort: session.reasoning_effort.clone(),
        web_search: session.web_search_enabled,
        instructions: if session.system_prompt.is_empty() {
            None
        } else {
            Some(session.system_prompt.clone())
        },
    };

    run_stream_pipeline(
        &state,
        StreamPipeline {
            session_id,
            assistant,
            api_key,
            api_base_url,
            config,
            input,
            language,
            should_auto_title,
        },
        &on_event,
    )
    .await
}

fn build_input(history: &[HistoryEntry]) -> Vec<Value> {
    let mut out = Vec::new();
    for entry in history {
        for item in &entry.search_items {
            out.push(item.clone());
        }
        if entry.role == "user" {
            out.push(json!({
                "role": "user",
                "content": [{ "type": "input_text", "text": entry.text }]
            }));
        } else if entry.role == "assistant" && !entry.text.trim().is_empty() {
            out.push(json!({
                "role": "assistant",
                "content": [{ "type": "output_text", "text": entry.text }]
            }));
        }
    }
    out
}

fn extract_search_items(output: &Value) -> Vec<Value> {
    let Some(items) = output.get("output").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter(|item| {
            item.get("type").and_then(Value::as_str) == Some("web_search_call")
                || item.get("type").and_then(Value::as_str) == Some("web_search_tool_result")
        })
        .cloned()
        .collect()
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state.db.get_settings().await.map_err(|e| e.to_string())
}

#[tauri::command]
fn get_system_locale() -> Option<String> {
    // `sys_locale` returns locales in priority order (LANGUAGE, LC_ALL,
    // LC_MESSAGES, LANG). Skip generic C/POSIX values so a `LANG=zh_CN.UTF-8`
    // system still reports Chinese even when LC_ALL happens to be C.UTF-8.
    sys_locale::get_locales().find(|locale| {
        let lower = locale.to_ascii_lowercase();
        lower != "c" && lower != "posix" && !lower.starts_with("c-")
    })
}

#[tauri::command]
async fn set_setting(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    state
        .db
        .set_setting(&key, &value)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_api_key_status(state: State<'_, AppState>) -> Result<bool, String> {
    state.secrets.has_api_key().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_api_key(state: State<'_, AppState>, key: String) -> Result<(), String> {
    state
        .secrets
        .set_api_key(&key)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clear_api_key(state: State<'_, AppState>) -> Result<(), String> {
    state
        .secrets
        .clear_api_key()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn toggle_main_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.set_always_on_top(true);
    }
    let Some(main) = app.get_webview_window("main") else {
        return Ok(());
    };
    if main.is_visible().map_err(|e| e.to_string())? {
        if main.is_focused().map_err(|e| e.to_string())? {
            main.hide().map_err(|e| e.to_string())?;
        } else {
            main.set_focus().map_err(|e| e.to_string())?;
        }
    } else {
        main.show().map_err(|e| e.to_string())?;
        main.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn set_pet_enabled(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    state
        .db
        .set_setting("pet_enabled", if enabled { "true" } else { "false" })
        .await
        .map_err(|e| e.to_string())?;
    state.pet_enabled.store(enabled, Ordering::Relaxed);
    if enabled {
        // Re-read settings so a previously dragged position is picked up.
        let settings = state.db.get_settings().await.map_err(|e| e.to_string())?;
        ensure_pet_window(&app, &settings)?;
    } else if let Some(pet) = app.get_webview_window("pet") {
        pet.destroy().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    if let Some(handle) = TRAY_HANDLE.get() {
        handle.update(|_| {});
    }
    Ok(())
}

#[tauri::command]
async fn set_pet_hit_region(
    app: tauri::AppHandle,
    width: u32,
    height: u32,
    alpha_mask: Vec<u8>,
) -> Result<(), String> {
    if alpha_mask.len() != (width as usize) * (height as usize) {
        return Err("alpha mask size mismatch".into());
    }
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let app_clone = app.clone();
        app.run_on_main_thread(move || {
            let result = apply_pet_hit_region_on_main(&app_clone, width, height, &alpha_mask);
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (width, height, alpha_mask);
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn apply_pet_hit_region_on_main(
    app: &tauri::AppHandle,
    width: u32,
    height: u32,
    alpha_mask: &[u8],
) -> Result<(), String> {
    use gtk::cairo::RectangleInt;
    use gtk::prelude::WidgetExt;

    let Some(pet) = app.get_webview_window("pet") else {
        return Ok(());
    };
    let gtk_window = pet.gtk_window().map_err(|e| e.to_string())?;
    let Some(gdk_window) = gtk_window.window() else {
        return Ok(());
    };

    let mut rectangles = Vec::new();
    for y in 0..height {
        let mut x = 0u32;
        while x < width {
            let idx = (y * width + x) as usize;
            if alpha_mask[idx] > 8 {
                let start = x;
                while x < width && alpha_mask[(y * width + x) as usize] > 8 {
                    x += 1;
                }
                rectangles.push(RectangleInt::new(
                    start as i32,
                    y as i32,
                    (x - start) as i32,
                    1,
                ));
            } else {
                x += 1;
            }
        }
    }
    let region = gtk::cairo::Region::create_rectangles(&rectangles);
    gdk_window.input_shape_combine_region(&region, 0, 0);
    Ok(())
}

#[tauri::command]
async fn stop_generation(state: State<'_, AppState>, session_id: String) -> Result<bool, String> {
    match state.generations.take(&session_id) {
        Some(handle) => {
            handle.abort();
            Ok(true)
        }
        None => Ok(false),
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.geometry_saver.save_latest();
    }
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn_pending() -> tokio::task::JoinHandle<()> {
        tokio::spawn(async {
            // Never resolves on its own, so the only way out is an abort.
            std::future::pending::<()>().await
        })
    }

    #[tokio::test]
    async fn generation_guard_registers_and_unregisters() {
        let registry = GenerationRegistry::default();
        let task = spawn_pending();
        {
            let _guard = registry.register("session-1", task.abort_handle());
            assert!(registry.contains("session-1"));
        }
        // Dropping the guard must clear the entry even though nobody called take().
        assert!(!registry.contains("session-1"));
        task.abort();
    }

    #[tokio::test]
    async fn taking_a_handle_aborts_the_task() {
        let registry = GenerationRegistry::default();
        let task = spawn_pending();
        let guard = registry.register("session-2", task.abort_handle());

        let handle = registry
            .take("session-2")
            .expect("handle should be registered");
        handle.abort();
        let result = task.await;
        assert!(result.expect_err("task was aborted").is_cancelled());

        // Already taken, so a second stop request is a no-op.
        assert!(registry.take("session-2").is_none());
        drop(guard);
    }

    #[tokio::test]
    async fn take_on_unknown_session_is_none() {
        let registry = GenerationRegistry::default();
        assert!(registry.take("missing").is_none());
    }

    #[tokio::test]
    async fn only_one_blank_session_and_it_is_promoted_on_first_message() {
        let dir = std::env::temp_dir().join(format!(
            "whale-talk-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let db = Database::open(&dir.join("test.db")).unwrap();
        let ephemeral = Mutex::new(HashMap::new());

        // "New chat" keeps the session in memory only.
        let first =
            create_ephemeral_session(&ephemeral, "deepseek-v4-flash", "high", false, "").unwrap();
        assert!(db.list_sessions().await.unwrap().is_empty());

        // A second click reuses the same blank session instead of stacking one.
        let second =
            create_ephemeral_session(&ephemeral, "deepseek-v4-flash", "high", false, "").unwrap();
        assert_eq!(first.id, second.id);
        assert_eq!(ephemeral.lock().unwrap().len(), 1);

        // The first message promotes it to the database and frees the slot.
        let promoted = promote_ephemeral_session(&db, &ephemeral, &first.id)
            .await
            .unwrap();
        assert_eq!(promoted.id, first.id);
        assert_eq!(db.list_sessions().await.unwrap().len(), 1);
        assert!(ephemeral.lock().unwrap().is_empty());

        // Only now can a fresh blank session be created.
        let third =
            create_ephemeral_session(&ephemeral, "deepseek-v4-flash", "high", false, "").unwrap();
        assert_ne!(third.id, first.id);

        // Unknown ids are rejected.
        assert!(
            promote_ephemeral_session(&db, &ephemeral, "missing")
                .await
                .is_err()
        );

        std::fs::remove_dir_all(&dir).ok();
    }
}
