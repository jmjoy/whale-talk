use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{Manager, PhysicalPosition, State, WindowEvent};
use tokio::task::AbortHandle;
use whale_core::api::{self, ChatConfig};
use whale_core::db::{AppSettings, ChatMessage, Database, HistoryEntry, SearchResult, Session};
use whale_core::{SecretStore, titles};

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum StreamEvent {
    MessageStarted { message: ChatMessage },
    ReasoningDelta { message_id: String, delta: String },
    TextDelta { message_id: String, delta: String },
    SearchStatus { status: String },
    Done { message: ChatMessage },
    Error { message_id: String, message: String },
    SessionUpdated { session: Session },
}

struct AppState {
    db: Arc<Database>,
    secrets: Arc<SecretStore>,
    http: reqwest::Client,
    generations: GenerationRegistry,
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let db = Database::open(&data_dir.join("whale-talk.db"))?;
            let settings = tauri::async_runtime::block_on(db.get_settings())?;
            let secrets = tauri::async_runtime::block_on(SecretStore::new())?;

            app.manage(AppState {
                db: Arc::new(db),
                secrets: Arc::new(secrets),
                http: reqwest::Client::new(),
                generations: GenerationRegistry::default(),
            });

            if let (Some(x), Some(y)) = (settings.pet_x, settings.pet_y) {
                if let Some(pet) = app.get_webview_window("pet") {
                    let _ = pet.set_position(PhysicalPosition::new(x as i32, y as i32));
                }
            }

            let app_handle = app.handle().clone();
            if let Some(main) = app.get_webview_window("main") {
                main.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.hide();
                        }
                    }
                });
            }

            let app_handle = app.handle().clone();
            if let Some(pet) = app.get_webview_window("pet") {
                let _ = pet.set_always_on_top(true);
                pet.on_window_event(move |event| {
                    if let WindowEvent::Moved(position) = event {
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
            stop_generation,
            get_settings,
            set_setting,
            get_system_locale,
            get_api_key_status,
            set_api_key,
            clear_api_key,
            toggle_main_window,
            set_pet_hit_region,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running 鲸语 Whale Talk");
}

#[tauri::command]
async fn get_sessions(state: State<'_, AppState>) -> Result<Vec<Session>, String> {
    state
        .db
        .list_sessions()
        .await
        .map_err(|e| e.to_string())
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
    state
        .db
        .create_session(
            &model,
            &effort,
            web_search_enabled.unwrap_or(false),
            system_prompt.as_deref().unwrap_or(""),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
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
async fn search(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    state
        .db
        .search(&query)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn summarize_title(
    state: State<'_, AppState>,
    session_id: String,
    language: String,
) -> Result<Session, String> {
    let session = state
        .db
        .get_session(&session_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "session not found".to_string())?;
    let history = state
        .db
        .get_input_history(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    let title = titles::summarize(
        &state.http,
        &state.secrets,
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

    let session = state
        .db
        .get_session(&session_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "session not found".to_string())?;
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

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let client = state.http.clone();
    let key = api_key.clone();
    let config_for_task = config.clone();
    let input_for_task = input.clone();
    let stream_task = tokio::spawn(async move {
        api::stream_chat(&client, &key, &config_for_task, &input_for_task, tx).await
    });
    // Dropped on every exit path, so a finished stream never leaves a stale
    // abort handle behind.
    let _generation = state
        .generations
        .register(&session_id, stream_task.abort_handle());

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
                    message_id: assistant.id.clone(),
                    delta,
                });
            }
            api::ApiEvent::TextDelta(delta) => {
                content.push_str(&delta);
                let _ = on_event.send(StreamEvent::TextDelta {
                    message_id: assistant.id.clone(),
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
                .update_assistant_stream(&assistant.id, &content, &reasoning)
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
            .fail_assistant_message(&assistant.id, &message)
            .await;
        let _ = on_event.send(StreamEvent::Error {
            message_id: assistant.id.clone(),
            message,
        });
        return Ok(());
    }

    if let Some(Err(error)) = stream_result {
        if !completed {
            let _ = state
                .db
                .fail_assistant_message(&assistant.id, &error.to_string())
                .await;
            let _ = on_event.send(StreamEvent::Error {
                message_id: assistant.id.clone(),
                message: error.to_string(),
            });
            return Ok(());
        }
    }

    let message = state
        .db
        .complete_assistant_message(&assistant.id, &content, &reasoning, search_items)
        .await
        .map_err(|e| e.to_string())?;
    let _ = on_event.send(StreamEvent::Done { message });

    if should_auto_title {
        if let Ok(title) = titles::summarize(
            &state.http,
            &state.secrets,
            &session.model,
            &language,
            &state
                .db
                .get_input_history(&session_id)
                .await
                .unwrap_or_default(),
        )
        .await
        {
            if !title.is_empty() && state.db.rename_session(&session_id, &title).await.is_ok() {
                if let Ok(Some(session)) = state.db.get_session(&session_id).await {
                    let _ = on_event.send(StreamEvent::SessionUpdated { session });
                }
            }
        }
    }

    Ok(())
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
async fn set_setting(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), String> {
    state
        .db
        .set_setting(&key, &value)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_api_key_status(state: State<'_, AppState>) -> Result<bool, String> {
    state
        .secrets
        .has_api_key()
        .await
        .map_err(|e| e.to_string())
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

        let handle = registry.take("session-2").expect("handle should be registered");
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
}
