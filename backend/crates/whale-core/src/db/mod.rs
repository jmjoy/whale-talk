use std::path::Path;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::{Error, Result};

const REASONING_EFFORTS: [&str; 4] = ["none", "low", "high", "max"];

/// Allowed values for the `theme` setting.
pub const THEMES: [&str; 3] = ["system", "light", "dark"];
/// Allowed values for the `background_preset` setting.
pub const BACKGROUND_PRESETS: [&str; 5] = ["none", "aurora", "dusk", "ocean", "mono"];
/// Allowed values for the `collapse_reasoning` setting.
pub const COLLAPSE_REASONING_MODES: [&str; 3] =
    ["always_collapsed", "collapsed_after_done", "always_expanded"];
/// Lower bound for the `font_scale` setting, in percent.
pub const FONT_SCALE_MIN: i64 = 80;
/// Upper bound for the `font_scale` setting, in percent.
pub const FONT_SCALE_MAX: i64 = 150;
/// Lower bound for the `pet_scale` setting, in percent.
pub const PET_SCALE_MIN: i64 = 50;
/// Upper bound for the `pet_scale` setting, in percent.
pub const PET_SCALE_MAX: i64 = 150;

#[derive(Debug, Clone, Serialize)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub web_search_enabled: bool,
    pub model: String,
    pub reasoning_effort: String,
    /// The system prompt in effect when this session was created, with
    /// variables already substituted. Frozen at creation time so later edits
    /// to the global template never change an existing session's behaviour.
    /// Empty when no system prompt was configured.
    pub system_prompt: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// Epoch ms of the user's most recent message. Falls back to `created_at`
    /// for sessions that have no user messages yet.
    pub last_user_message_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatMessage {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub reasoning: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search_items: Option<Vec<Value>>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub seq: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResult {
    pub session_id: String,
    pub session_title: String,
    pub message_id: Option<String>,
    pub kind: String,
    pub snippet: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct HistoryEntry {
    pub role: String,
    pub text: String,
    pub search_items: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct AppSettings {
    pub language: String,
    pub model: String,
    /// One of `COLLAPSE_REASONING_MODES`.
    pub collapse_reasoning: String,
    pub pet_x: Option<i64>,
    pub pet_y: Option<i64>,
    /// Whether the desktop pet window is shown. Off by default.
    pub pet_enabled: bool,
    /// Percentage scale of the pet window, from `PET_SCALE_MIN` to
    /// `PET_SCALE_MAX` (100 = the base 180px size).
    pub pet_scale: i64,
    /// Saved main-window geometry, in physical pixels.
    pub window_x: Option<i64>,
    pub window_y: Option<i64>,
    pub window_width: Option<i64>,
    pub window_height: Option<i64>,
    pub theme: String,
    pub background_preset: String,
    pub background_opacity: i64,
    pub background_blur: i64,
    /// Base URL of the DeepSeek Responses API, without the `/responses`
    /// suffix. Empty means the built-in default (`https://api.deepseek.com`).
    pub api_base_url: String,
    /// Template for the system prompt injected into new sessions. May contain
    /// `$model` and `$date` placeholders. Empty means no system prompt.
    pub system_prompt: String,
    /// CSS `font-family` value applied to the whole UI.
    pub font_family: String,
    /// Percentage scale applied to every font-size token, from
    /// `FONT_SCALE_MIN` to `FONT_SCALE_MAX`.
    pub font_scale: i64,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: "auto".into(),
            model: "deepseek-v4-flash".into(),
            collapse_reasoning: "collapsed_after_done".into(),
            pet_x: None,
            pet_y: None,
            pet_enabled: false,
            pet_scale: 100,
            window_x: None,
            window_y: None,
            window_width: None,
            window_height: None,
            theme: "system".into(),
            background_preset: "aurora".into(),
            background_opacity: 35,
            background_blur: 12,
            api_base_url: String::new(),
            system_prompt: String::new(),
            font_family: String::new(),
            font_scale: 100,
        }
    }
}

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        init_schema(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub async fn list_sessions(&self) -> Result<Vec<Session>> {
        let conn = self.conn.lock().await;
        let mut stmt = conn.prepare(
            "SELECT id, title, web_search_enabled, model, reasoning_effort, system_prompt, created_at, updated_at, last_user_message_at
             FROM sessions ORDER BY last_user_message_at DESC, created_at DESC",
        )?;
        let rows = stmt.query_map([], row_to_session)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub async fn get_session(&self, id: &str) -> Result<Option<Session>> {
        let conn = self.conn.lock().await;
        let session = conn
            .query_row(
                "SELECT id, title, web_search_enabled, model, reasoning_effort, system_prompt, created_at, updated_at, last_user_message_at
                 FROM sessions WHERE id = ?1",
                params![id],
                row_to_session,
            )
            .optional()?;
        Ok(session)
    }

    pub async fn create_session(
        &self,
        model: &str,
        reasoning_effort: &str,
        web_search_enabled: bool,
        system_prompt: &str,
    ) -> Result<Session> {
        let session =
            new_blank_session(model, reasoning_effort, web_search_enabled, system_prompt)?;
        let conn = self.conn.lock().await;
        conn.execute(
            "INSERT INTO sessions (id, title, web_search_enabled, model, reasoning_effort, system_prompt, created_at, updated_at, last_user_message_at)
             VALUES (?1, '', ?2, ?3, ?4, ?5, ?6, ?6, ?6)",
            params![
                session.id,
                session.web_search_enabled as i64,
                session.model,
                session.reasoning_effort,
                session.system_prompt,
                session.created_at
            ],
        )?;
        Ok(session)
    }

    /// Persists a session that was previously created in memory (e.g. a blank
    /// "new chat" that only becomes permanent once it has real content).
    pub async fn insert_session(&self, session: &Session) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "INSERT INTO sessions (id, title, web_search_enabled, model, reasoning_effort, system_prompt, created_at, updated_at, last_user_message_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                session.id,
                session.title,
                session.web_search_enabled as i64,
                session.model,
                session.reasoning_effort,
                session.system_prompt,
                session.created_at,
                session.updated_at,
                session.last_user_message_at
            ],
        )?;
        Ok(())
    }

    pub async fn delete_session(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute("DELETE FROM sessions WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub async fn rename_session(&self, id: &str, title: &str) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![title, now_ms(), id],
        )?;
        Ok(())
    }

    pub async fn update_session_config(
        &self,
        id: &str,
        model: Option<&str>,
        reasoning_effort: Option<&str>,
        web_search_enabled: Option<bool>,
    ) -> Result<Session> {
        let conn = self.conn.lock().await;
        let current = conn
            .query_row(
                "SELECT id, title, web_search_enabled, model, reasoning_effort, system_prompt, created_at, updated_at, last_user_message_at
                 FROM sessions WHERE id = ?1",
                params![id],
                row_to_session,
            )
            .optional()?
            .ok_or_else(|| Error::InvalidArgument("session not found".into()))?;
        let model = model.unwrap_or(&current.model);
        let effort = reasoning_effort.unwrap_or(&current.reasoning_effort);
        validate_effort(effort)?;
        let web = web_search_enabled.unwrap_or(current.web_search_enabled);
        conn.execute(
            "UPDATE sessions SET model = ?1, reasoning_effort = ?2, web_search_enabled = ?3, updated_at = ?4
             WHERE id = ?5",
            params![model, effort, web as i64, now_ms(), id],
        )?;
        let session = conn
            .query_row(
                "SELECT id, title, web_search_enabled, model, reasoning_effort, system_prompt, created_at, updated_at, last_user_message_at
                 FROM sessions WHERE id = ?1",
                params![id],
                row_to_session,
            )?;
        Ok(session)
    }

    pub async fn get_messages(&self, session_id: &str) -> Result<Vec<ChatMessage>> {
        let conn = self.conn.lock().await;
        let mut stmt = conn.prepare(
            "SELECT id, session_id, role, content, reasoning, search_items, status, error, seq, created_at
             FROM messages WHERE session_id = ?1 ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map(params![session_id], row_to_message)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub async fn insert_user_message(&self, session_id: &str, text: &str) -> Result<ChatMessage> {
        let conn = self.conn.lock().await;
        let seq = next_seq(&conn, session_id)?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        conn.execute(
            "INSERT INTO messages (id, session_id, role, content, reasoning, search_items, status, seq, created_at)
             VALUES (?1, ?2, 'user', ?3, '', NULL, 'done', ?4, ?5)",
            params![id, session_id, text, seq, now],
        )?;
        conn.execute(
            "UPDATE sessions SET updated_at = ?1, last_user_message_at = ?1 WHERE id = ?2",
            params![now, session_id],
        )?;
        Ok(ChatMessage {
            id,
            session_id: session_id.to_string(),
            role: "user".into(),
            content: text.to_string(),
            reasoning: String::new(),
            search_items: None,
            status: "done".into(),
            error: None,
            seq,
            created_at: now,
        })
    }

    pub async fn insert_assistant_message(&self, session_id: &str) -> Result<ChatMessage> {
        let conn = self.conn.lock().await;
        let seq = next_seq(&conn, session_id)?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        conn.execute(
            "INSERT INTO messages (id, session_id, role, content, reasoning, search_items, status, seq, created_at)
             VALUES (?1, ?2, 'assistant', '', '', NULL, 'streaming', ?3, ?4)",
            params![id, session_id, seq, now],
        )?;
        Ok(ChatMessage {
            id,
            session_id: session_id.to_string(),
            role: "assistant".into(),
            content: String::new(),
            reasoning: String::new(),
            search_items: None,
            status: "streaming".into(),
            error: None,
            seq,
            created_at: now,
        })
    }

    pub async fn update_assistant_stream(
        &self,
        id: &str,
        content: &str,
        reasoning: &str,
    ) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "UPDATE messages SET content = ?1, reasoning = ?2 WHERE id = ?3",
            params![content, reasoning, id],
        )?;
        Ok(())
    }

    pub async fn complete_assistant_message(
        &self,
        id: &str,
        content: &str,
        reasoning: &str,
        search_items: Vec<Value>,
    ) -> Result<ChatMessage> {
        let conn = self.conn.lock().await;
        let search_json = if search_items.is_empty() {
            None
        } else {
            Some(serde_json::to_string(&search_items)?)
        };
        conn.execute(
            "UPDATE messages SET content = ?1, reasoning = ?2, search_items = ?3, status = 'done', error = NULL WHERE id = ?4",
            params![content, reasoning, search_json, id],
        )?;
        let msg = conn
            .query_row(
                "SELECT id, session_id, role, content, reasoning, search_items, status, error, seq, created_at
                 FROM messages WHERE id = ?1",
                params![id],
                row_to_message,
            )?;
        Ok(msg)
    }

    pub async fn fail_assistant_message(&self, id: &str, error: &str) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "UPDATE messages SET status = 'error', error = ?1 WHERE id = ?2",
            params![error, id],
        )?;
        Ok(())
    }

    pub async fn get_message(&self, id: &str) -> Result<Option<ChatMessage>> {
        let conn = self.conn.lock().await;
        let result = conn.query_row(
            "SELECT id, session_id, role, content, reasoning, search_items, status, error, seq, created_at
             FROM messages WHERE id = ?1",
            params![id],
            row_to_message,
        );
        match result {
            Ok(message) => Ok(Some(message)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Overwrites the content of a persisted user message. The FTS
    /// `messages_au` trigger keeps the search index in sync automatically.
    pub async fn update_user_message(&self, id: &str, content: &str) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "UPDATE messages SET content = ?1 WHERE id = ?2 AND role = 'user'",
            params![content, id],
        )?;
        Ok(())
    }

    /// Deletes every message in a session with a `seq` strictly greater than
    /// `seq` — i.e. everything after the message being edited. The FTS
    /// `messages_ad` trigger keeps the search index in sync automatically.
    /// `seq` values are kept as-is; ordering is `seq ASC` and gaps are harmless.
    pub async fn delete_messages_after(&self, session_id: &str, seq: i64) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "DELETE FROM messages WHERE session_id = ?1 AND seq > ?2",
            params![session_id, seq],
        )?;
        Ok(())
    }

    /// Bumps a session's timestamps after messages changed under it, so
    /// `last_user_message_at` never points at a discarded message.
    pub async fn touch_session(
        &self,
        session_id: &str,
        last_user_message_at: i64,
    ) -> Result<()> {
        let conn = self.conn.lock().await;
        conn.execute(
            "UPDATE sessions SET updated_at = ?1, last_user_message_at = ?2 WHERE id = ?3",
            params![now_ms(), last_user_message_at, session_id],
        )?;
        Ok(())
    }

    pub async fn get_input_history(&self, session_id: &str) -> Result<Vec<HistoryEntry>> {
        let conn = self.conn.lock().await;
        let mut stmt = conn.prepare(
            "SELECT role, content, search_items FROM messages
             WHERE session_id = ?1 AND status != 'error' ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map(params![session_id], |row| {
            let role: String = row.get(0)?;
            let text: String = row.get(1)?;
            let search: Option<String> = row.get(2)?;
            let search_items = search
                .as_deref()
                .and_then(|raw| serde_json::from_str::<Vec<Value>>(raw).ok())
                .unwrap_or_default();
            Ok(HistoryEntry {
                role,
                text,
                search_items,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub async fn search(&self, query: &str) -> Result<Vec<SearchResult>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().await;
        let mut out = Vec::new();
        if query.chars().count() >= 3 {
            self.search_fts(&conn, query, &mut out)?;
        } else {
            self.search_like(&conn, query, &mut out)?;
        }
        out.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
        Ok(out)
    }

    fn search_fts(&self, conn: &Connection, query: &str, out: &mut Vec<SearchResult>) -> Result<()> {
        let match_query = fts_match_query(query);
        let mut msg_stmt = conn.prepare(
            "SELECT m.id, m.session_id, m.content, s.title, s.updated_at
             FROM messages_fts
             JOIN messages m ON m.rowid = messages_fts.rowid
             JOIN sessions s ON s.id = m.session_id
             WHERE messages_fts MATCH ?1
             ORDER BY bm25(messages_fts)
             LIMIT 50",
        )?;
        let rows = msg_stmt.query_map(params![match_query], |row| {
            let message_id: String = row.get(0)?;
            let session_id: String = row.get(1)?;
            let content: String = row.get(2)?;
            let title: String = row.get(3)?;
            let updated_at: i64 = row.get(4)?;
            Ok(SearchResult {
                session_id,
                session_title: title,
                message_id: Some(message_id),
                kind: "message".into(),
                snippet: make_snippet(&content, query, 100),
                updated_at,
            })
        })?;
        for row in rows {
            out.push(row?);
        }

        let mut ses_stmt = conn.prepare(
            "SELECT s.id, s.title, s.updated_at
             FROM sessions_fts
             JOIN sessions s ON s.rowid = sessions_fts.rowid
             WHERE sessions_fts MATCH ?1
             ORDER BY bm25(sessions_fts)
             LIMIT 20",
        )?;
        let rows = ses_stmt.query_map(params![match_query], |row| {
            let session_id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let updated_at: i64 = row.get(2)?;
            Ok(SearchResult {
                session_id,
                session_title: title.clone(),
                message_id: None,
                kind: "title".into(),
                snippet: title,
                updated_at,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
        Ok(())
    }

    fn search_like(&self, conn: &Connection, query: &str, out: &mut Vec<SearchResult>) -> Result<()> {
        let pattern = format!("%{}%", query.to_lowercase());
        let mut msg_stmt = conn.prepare(
            "SELECT m.id, m.session_id, m.content, s.title, s.updated_at
             FROM messages m JOIN sessions s ON s.id = m.session_id
             WHERE LOWER(m.content) LIKE ?1
             ORDER BY s.updated_at DESC LIMIT 50",
        )?;
        let rows = msg_stmt.query_map(params![pattern], |row| {
            let message_id: String = row.get(0)?;
            let session_id: String = row.get(1)?;
            let content: String = row.get(2)?;
            let title: String = row.get(3)?;
            let updated_at: i64 = row.get(4)?;
            Ok(SearchResult {
                session_id,
                session_title: title,
                message_id: Some(message_id),
                kind: "message".into(),
                snippet: make_snippet(&content, query, 100),
                updated_at,
            })
        })?;
        for row in rows {
            out.push(row?);
        }

        let mut ses_stmt = conn.prepare(
            "SELECT id, title, updated_at FROM sessions WHERE LOWER(title) LIKE ?1
             ORDER BY updated_at DESC LIMIT 20",
        )?;
        let rows = ses_stmt.query_map(params![pattern], |row| {
            let session_id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let updated_at: i64 = row.get(2)?;
            Ok(SearchResult {
                session_id,
                session_title: title.clone(),
                message_id: None,
                kind: "title".into(),
                snippet: title,
                updated_at,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
        Ok(())
    }

    pub async fn get_settings(&self) -> Result<AppSettings> {
        let conn = self.conn.lock().await;
        let mut settings = AppSettings::default();
        if let Some(v) = get_setting(&conn, "language")? {
            settings.language = v;
        }
        if let Some(v) = get_setting(&conn, "model")? {
            settings.model = v;
        }
        if let Some(v) = get_setting(&conn, "collapse_reasoning")? {
            settings.collapse_reasoning = v;
        }
        if let Some(v) = get_setting(&conn, "pet_x")? {
            settings.pet_x = v.parse().ok();
        }
        if let Some(v) = get_setting(&conn, "pet_y")? {
            settings.pet_y = v.parse().ok();
        }
        if let Some(v) = get_setting(&conn, "pet_enabled")? {
            settings.pet_enabled = v == "true";
        }
        if let Some(v) = get_setting(&conn, "pet_scale")?
            && let Ok(parsed) = v.parse()
        {
            settings.pet_scale = parsed;
        }
        if let Some(v) = get_setting(&conn, "window_x")? {
            settings.window_x = v.parse().ok();
        }
        if let Some(v) = get_setting(&conn, "window_y")? {
            settings.window_y = v.parse().ok();
        }
        if let Some(v) = get_setting(&conn, "window_width")? {
            settings.window_width = v.parse().ok();
        }
        if let Some(v) = get_setting(&conn, "window_height")? {
            settings.window_height = v.parse().ok();
        }
        if let Some(v) = get_setting(&conn, "theme")? {
            settings.theme = v;
        }
        if let Some(v) = get_setting(&conn, "background_preset")? {
            settings.background_preset = v;
        }
        if let Some(v) = get_setting(&conn, "background_opacity")?
            && let Ok(parsed) = v.parse()
        {
            settings.background_opacity = parsed;
        }
        if let Some(v) = get_setting(&conn, "background_blur")?
            && let Ok(parsed) = v.parse()
        {
            settings.background_blur = parsed;
        }
        if let Some(v) = get_setting(&conn, "system_prompt")? {
            settings.system_prompt = v;
        }
        if let Some(v) = get_setting(&conn, "api_base_url")? {
            settings.api_base_url = v;
        }
        if let Some(v) = get_setting(&conn, "font_family")? {
            settings.font_family = v;
        }
        if let Some(v) = get_setting(&conn, "font_scale")?
            && let Ok(parsed) = v.parse()
        {
            settings.font_scale = parsed;
        }
        Ok(settings)
    }

    pub async fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        match key {
            "language" | "model" | "system_prompt" | "font_family" | "api_base_url" => {}
            "collapse_reasoning" => {
                validate_enum(value, &COLLAPSE_REASONING_MODES, "collapse_reasoning")?
            }
            "pet_x" | "pet_y" | "window_x" | "window_y" | "window_width" | "window_height" => {
                value
                    .parse::<i64>()
                    .map_err(|_| Error::InvalidArgument("window geometry must be an integer".into()))?;
            }
            "pet_enabled" => {
                if value != "true" && value != "false" {
                    return Err(Error::InvalidArgument(
                        "pet_enabled must be \"true\" or \"false\"".into(),
                    ));
                }
            }
            "pet_scale" => validate_range(value, PET_SCALE_MIN, PET_SCALE_MAX, "pet_scale")?,
            "theme" => validate_enum(value, &THEMES, "theme")?,
            "background_preset" => {
                validate_enum(value, &BACKGROUND_PRESETS, "background_preset")?
            }
            "background_opacity" => validate_range(value, 0, 100, "background_opacity")?,
            "background_blur" => validate_range(value, 0, 40, "background_blur")?,
            "font_scale" => validate_range(value, FONT_SCALE_MIN, FONT_SCALE_MAX, "font_scale")?,
            _ => return Err(Error::InvalidArgument(format!("unknown setting {key}"))),
        }
        let conn = self.conn.lock().await;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }
}

/// Builds a blank session without writing it to the database. The caller keeps
/// it in memory (a "new chat") and decides when it deserves a row: typically
/// on the first user message.
pub fn new_blank_session(
    model: &str,
    reasoning_effort: &str,
    web_search_enabled: bool,
    system_prompt: &str,
) -> Result<Session> {
    validate_effort(reasoning_effort)?;
    let id = Uuid::new_v4().to_string();
    let now = now_ms();
    Ok(Session {
        id,
        title: String::new(),
        web_search_enabled,
        model: model.to_string(),
        reasoning_effort: reasoning_effort.to_string(),
        system_prompt: system_prompt.to_string(),
        created_at: now,
        updated_at: now,
        last_user_message_at: now,
    })
}

pub fn validate_effort(effort: &str) -> Result<()> {
    if REASONING_EFFORTS.contains(&effort) {
        Ok(())
    } else {
        Err(Error::InvalidArgument(format!(
            "reasoning_effort must be one of {}",
            REASONING_EFFORTS.join(", ")
        )))
    }
}

fn validate_enum(value: &str, allowed: &[&str], key: &str) -> Result<()> {
    if allowed.contains(&value) {
        Ok(())
    } else {
        Err(Error::InvalidArgument(format!(
            "{key} must be one of {}",
            allowed.join(", ")
        )))
    }
}

fn validate_range(value: &str, min: i64, max: i64, key: &str) -> Result<()> {
    let parsed = value
        .parse::<i64>()
        .map_err(|_| Error::InvalidArgument(format!("{key} must be an integer")))?;
    if parsed < min || parsed > max {
        return Err(Error::InvalidArgument(format!(
            "{key} must be between {min} and {max}"
        )));
    }
    Ok(())
}

fn row_to_session(row: &Row<'_>) -> rusqlite::Result<Session> {
    Ok(Session {
        id: row.get(0)?,
        title: row.get(1)?,
        web_search_enabled: row.get::<_, i64>(2)? != 0,
        model: row.get(3)?,
        reasoning_effort: row.get(4)?,
        system_prompt: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        last_user_message_at: row.get(8)?,
    })
}

fn row_to_message(row: &Row<'_>) -> rusqlite::Result<ChatMessage> {
    let search: Option<String> = row.get(5)?;
    let search_items = match search.as_deref() {
        Some(raw) => serde_json::from_str::<Vec<Value>>(raw).ok(),
        None => None,
    };
    Ok(ChatMessage {
        id: row.get(0)?,
        session_id: row.get(1)?,
        role: row.get(2)?,
        content: row.get(3)?,
        reasoning: row.get(4)?,
        search_items,
        status: row.get(6)?,
        error: row.get(7)?,
        seq: row.get(8)?,
        created_at: row.get(9)?,
    })
}

fn next_seq(conn: &Connection, session_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE session_id = ?1",
        params![session_id],
        |row| row.get(0),
    )
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn get_setting(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
}

fn fts_match_query(query: &str) -> String {
    query
        .split_whitespace()
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

fn make_snippet(text: &str, query: &str, radius: usize) -> String {
    let lower = text.to_lowercase();
    let q = query.to_lowercase();
    if let Some(idx) = lower.find(&q) {
        let chars: Vec<char> = text.chars().collect();
        let q_len = q.chars().count();
        let start = text[..idx].chars().count().saturating_sub(radius);
        let end = (start + q_len + radius * 2).min(chars.len());
        let mut out = String::new();
        if start > 0 {
            out.push('…');
        }
        out.extend(chars[start..end].iter());
        if end < chars.len() {
            out.push('…');
        }
        out
    } else {
        let mut out = String::new();
        out.extend(text.chars().take(240));
        if text.chars().count() > 240 {
            out.push('…');
        }
        out
    }
}

fn init_schema(conn: &mut Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;

         CREATE TABLE IF NOT EXISTS sessions (
             id TEXT PRIMARY KEY,
             title TEXT NOT NULL DEFAULT '',
             web_search_enabled INTEGER NOT NULL DEFAULT 0,
             model TEXT NOT NULL DEFAULT 'deepseek-v4-flash',
             reasoning_effort TEXT NOT NULL DEFAULT 'high',
             system_prompt TEXT NOT NULL DEFAULT '',
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL,
             last_user_message_at INTEGER NOT NULL
         );

         CREATE TABLE IF NOT EXISTS messages (
             id TEXT PRIMARY KEY,
             session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
             role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
             content TEXT NOT NULL DEFAULT '',
             reasoning TEXT NOT NULL DEFAULT '',
             search_items TEXT,
             status TEXT NOT NULL DEFAULT 'streaming',
             error TEXT,
             seq INTEGER NOT NULL,
             created_at INTEGER NOT NULL
         );

         CREATE TABLE IF NOT EXISTS settings (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );",
    )?;

    // Older databases were created before the `system_prompt` and
    // `last_user_message_at` columns existed. `CREATE TABLE IF NOT EXISTS`
    // cannot add columns to an existing table, so migrate them here. The FTS
    // index is dropped first because adding columns to its content table can
    // leave the external-content index unusable.
    let sessions_need_column_migration = !column_exists(conn, "sessions", "system_prompt")?
        || !column_exists(conn, "sessions", "last_user_message_at")?;
    if sessions_need_column_migration {
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS sessions_ai;
             DROP TRIGGER IF EXISTS sessions_ad;
             DROP TRIGGER IF EXISTS sessions_au;
             DROP TABLE IF EXISTS sessions_fts;",
        )?;
    }

    if !column_exists(conn, "sessions", "system_prompt")? {
        conn.execute(
            "ALTER TABLE sessions ADD COLUMN system_prompt TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }

    // Older databases were created before the `last_user_message_at` column
    // existed. Backfill it from the latest user message, falling back to the
    // session creation time for empty conversations.
    if !column_exists(conn, "sessions", "last_user_message_at")? {
        conn.execute(
            "ALTER TABLE sessions ADD COLUMN last_user_message_at INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
        conn.execute(
            "UPDATE sessions
             SET last_user_message_at = COALESCE(
                 (SELECT MAX(m.created_at) FROM messages m
                  WHERE m.session_id = sessions.id AND m.role = 'user'),
                 created_at
             )",
            [],
        )?;
    }

    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
             title,
             content='sessions',
             content_rowid='rowid',
             tokenize='trigram'
         );
         CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
             content,
             content='messages',
             content_rowid='rowid',
             tokenize='trigram'
         );

         CREATE TRIGGER IF NOT EXISTS sessions_ai AFTER INSERT ON sessions BEGIN
             INSERT INTO sessions_fts(rowid, title) VALUES (new.rowid, new.title);
         END;
         CREATE TRIGGER IF NOT EXISTS sessions_ad AFTER DELETE ON sessions BEGIN
             INSERT INTO sessions_fts(sessions_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
         END;
         CREATE TRIGGER IF NOT EXISTS sessions_au AFTER UPDATE ON sessions BEGIN
             INSERT INTO sessions_fts(sessions_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
             INSERT INTO sessions_fts(rowid, title) VALUES (new.rowid, new.title);
         END;

         CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
             INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
         END;
         CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
             INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
         END;
         CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
             INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
             INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
         END;

         CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, seq);
         CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status);",
    )?;

    if sessions_need_column_migration {
        conn.execute(
            "INSERT INTO sessions_fts(sessions_fts) VALUES('rebuild')",
            [],
        )?;
    }

    Ok(())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn session_and_message_crud() {
        let dir = std::env::temp_dir().join(format!("whale-test-{}", Uuid::new_v4()));
        let db = Database::open(&dir.join("test.db")).unwrap();
        let session = db
            .create_session("deepseek-v4-flash", "high", true, "")
            .await
            .unwrap();
        assert_eq!(session.model, "deepseek-v4-flash");
        let user = db.insert_user_message(&session.id, "hello 世界").await.unwrap();
        let session_after_user = db.get_session(&session.id).await.unwrap().unwrap();
        assert_eq!(session_after_user.last_user_message_at, user.created_at);
        let assistant = db.insert_assistant_message(&session.id).await.unwrap();
        db.update_assistant_stream(&assistant.id, "hi", "thinking")
            .await
            .unwrap();
        db.complete_assistant_message(&assistant.id, "hi", "thinking", vec![])
            .await
            .unwrap();
        let session_after_assistant = db.get_session(&session.id).await.unwrap().unwrap();
        assert_eq!(
            session_after_assistant.last_user_message_at,
            user.created_at
        );
        let messages = db.get_messages(&session.id).await.unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].id, user.id);
        assert_eq!(messages[1].content, "hi");

        let results = db.search("hello").await.unwrap();
        assert!(results.iter().any(|r| r.message_id == Some(user.id.clone())));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn list_sessions_orders_by_last_user_message_at() {
        let (dir, db) = temp_db().await;
        let first = db
            .create_session("deepseek-v4-flash", "high", false, "")
            .await
            .unwrap();
        let second = db
            .create_session("deepseek-v4-flash", "high", false, "")
            .await
            .unwrap();
        {
            let conn = db.conn.lock().await;
            // `second` has a newer generic `updated_at`, but `first` has the
            // newer user message, so it must come first.
            conn.execute(
                "UPDATE sessions SET last_user_message_at = 2000 WHERE id = ?1",
                params![first.id],
            )
            .unwrap();
            conn.execute(
                "UPDATE sessions SET last_user_message_at = 1000, updated_at = 3000 WHERE id = ?1",
                params![second.id],
            )
            .unwrap();
        }
        let sessions = db.list_sessions().await.unwrap();
        assert_eq!(sessions[0].id, first.id);
        assert_eq!(sessions[1].id, second.id);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn editing_a_user_message_truncates_the_session() {
        let (dir, db) = temp_db().await;
        let session = db
            .create_session("deepseek-v4-flash", "high", false, "")
            .await
            .unwrap();
        let user = db.insert_user_message(&session.id, "hello").await.unwrap();
        let first_reply = db.insert_assistant_message(&session.id).await.unwrap();
        db.complete_assistant_message(&first_reply.id, "hi", "", vec![])
            .await
            .unwrap();
        let last_user = db
            .insert_user_message(&session.id, "follow-up")
            .await
            .unwrap();
        assert_eq!(db.get_messages(&session.id).await.unwrap().len(), 3);

        db.update_user_message(&user.id, "hello (edited)")
            .await
            .unwrap();
        db.delete_messages_after(&session.id, user.seq).await.unwrap();
        db.touch_session(&session.id, user.created_at).await.unwrap();

        let messages = db.get_messages(&session.id).await.unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].id, user.id);
        assert_eq!(messages[0].content, "hello (edited)");

        // The last user message now points at the edited message, so the
        // sidebar ordering stays consistent.
        let updated_session = db.get_session(&session.id).await.unwrap().unwrap();
        assert_eq!(updated_session.last_user_message_at, user.created_at);
        assert_ne!(updated_session.last_user_message_at, last_user.created_at);

        // Deleting must also clean the search index (FTS messages_ad trigger).
        let results = db.search("follow-up").await.unwrap();
        assert!(!results.iter().any(|r| r.message_id == Some(user.id.clone())));
        assert!(!results.iter().any(|r| r.message_id == Some(last_user.id.clone())));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn create_session_freezes_system_prompt() {
        let dir = std::env::temp_dir().join(format!("whale-test-{}", Uuid::new_v4()));
        let db = Database::open(&dir.join("test.db")).unwrap();
        let session = db
            .create_session("deepseek-v4-flash", "high", false, "You are helpful.")
            .await
            .unwrap();
        assert_eq!(session.system_prompt, "You are helpful.");
        let fetched = db.get_session(&session.id).await.unwrap().unwrap();
        assert_eq!(fetched.system_prompt, "You are helpful.");

        // Later global setting changes must not affect an already-created
        // session's frozen prompt.
        db.set_setting("system_prompt", "A different prompt")
            .await
            .unwrap();
        let refetched = db.get_session(&session.id).await.unwrap().unwrap();
        assert_eq!(refetched.system_prompt, "You are helpful.");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn blank_session_is_not_persisted_until_inserted() {
        let (dir, db) = temp_db().await;
        let blank = new_blank_session("deepseek-v4-flash", "high", true, "").unwrap();

        // A blank "new chat" must not create a database row by itself.
        assert!(db.list_sessions().await.unwrap().is_empty());
        assert!(db.get_session(&blank.id).await.unwrap().is_none());
        assert!(db.get_messages(&blank.id).await.unwrap().is_empty());

        // Once promoted (first message sent), the row appears with its config.
        db.insert_session(&blank).await.unwrap();
        let sessions = db.list_sessions().await.unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, blank.id);
        assert_eq!(sessions[0].model, "deepseek-v4-flash");
        assert!(sessions[0].web_search_enabled);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn legacy_sessions_table_is_migrated_with_new_columns() {
        let dir = std::env::temp_dir().join(format!("whale-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("legacy.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL DEFAULT '',
                    web_search_enabled INTEGER NOT NULL DEFAULT 0,
                    model TEXT NOT NULL DEFAULT 'deepseek-v4-flash',
                    reasoning_effort TEXT NOT NULL DEFAULT 'high',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE messages (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
                    content TEXT NOT NULL DEFAULT '',
                    reasoning TEXT NOT NULL DEFAULT '',
                    search_items TEXT,
                    status TEXT NOT NULL DEFAULT 'streaming',
                    error TEXT,
                    seq INTEGER NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE VIRTUAL TABLE sessions_fts USING fts5(
                    title,
                    content='sessions',
                    content_rowid='rowid',
                    tokenize='trigram'
                );
                CREATE TRIGGER sessions_au AFTER UPDATE ON sessions BEGIN
                    INSERT INTO sessions_fts(sessions_fts, rowid, title)
                        VALUES ('delete', old.rowid, old.title);
                    INSERT INTO sessions_fts(rowid, title) VALUES (new.rowid, new.title);
                END;",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions (id, title, web_search_enabled, model, reasoning_effort, created_at, updated_at)
                 VALUES ('legacy', 'Old chat', 0, 'deepseek-v4-flash', 'high', 1, 1)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages (id, session_id, role, content, reasoning, search_items, status, error, seq, created_at)
                 VALUES ('legacy-user', 'legacy', 'user', 'hi', '', NULL, 'done', NULL, 1, 500)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages (id, session_id, role, content, reasoning, search_items, status, error, seq, created_at)
                 VALUES ('legacy-assistant', 'legacy', 'assistant', 'hello', '', NULL, 'done', NULL, 2, 2000)",
                [],
            )
            .unwrap();
        }
        let db = Database::open(&db_path).unwrap();
        let legacy = db.get_session("legacy").await.unwrap().unwrap();
        assert_eq!(legacy.title, "Old chat");
        assert_eq!(legacy.system_prompt, "");
        // The backfill must use the latest user message, not the later
        // assistant reply.
        assert_eq!(legacy.last_user_message_at, 500);
        let session = db
            .create_session("deepseek-v4-flash", "high", false, "Hello")
            .await
            .unwrap();
        assert_eq!(session.system_prompt, "Hello");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn update_session_config_validates_effort() {
        let dir = std::env::temp_dir().join(format!("whale-test-{}", Uuid::new_v4()));
        let db = Database::open(&dir.join("test.db")).unwrap();
        let session = db
            .create_session("deepseek-v4-flash", "high", false, "")
            .await
            .unwrap();
        let updated = db
            .update_session_config(&session.id, None, Some("none"), Some(true))
            .await
            .unwrap();
        assert_eq!(updated.reasoning_effort, "none");
        assert!(updated.web_search_enabled);
        assert!(db
            .update_session_config(&session.id, None, Some("bogus"), None)
            .await
            .is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    async fn temp_db() -> (std::path::PathBuf, Database) {
        let dir = std::env::temp_dir().join(format!("whale-test-{}", Uuid::new_v4()));
        let db = Database::open(&dir.join("test.db")).unwrap();
        (dir, db)
    }

    #[tokio::test]
    async fn appearance_defaults_match_spec() {
        let (dir, db) = temp_db().await;
        let settings = db.get_settings().await.unwrap();
        assert_eq!(settings.theme, "system");
        assert_eq!(settings.background_preset, "aurora");
        assert_eq!(settings.background_opacity, 35);
        assert_eq!(settings.background_blur, 12);
        assert_eq!(settings.collapse_reasoning, "collapsed_after_done");
        assert_eq!(settings.system_prompt, "");
        assert_eq!(settings.font_family, "");
        assert_eq!(settings.font_scale, 100);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn theme_setting_is_validated() {
        let (dir, db) = temp_db().await;
        for theme in THEMES {
            db.set_setting("theme", theme).await.unwrap();
        }
        assert!(db.set_setting("theme", "solarized").await.is_err());
        assert!(db.set_setting("theme", "").await.is_err());
        assert!(db.set_setting("theme", "Dark").await.is_err());
        db.set_setting("theme", "dark").await.unwrap();
        assert_eq!(db.get_settings().await.unwrap().theme, "dark");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn background_preset_is_validated() {
        let (dir, db) = temp_db().await;
        for preset in BACKGROUND_PRESETS {
            db.set_setting("background_preset", preset).await.unwrap();
        }
        assert!(db.set_setting("background_preset", "rainbow").await.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn background_ranges_are_validated() {
        let (dir, db) = temp_db().await;
        for value in ["0", "50", "100"] {
            db.set_setting("background_opacity", value).await.unwrap();
        }
        assert!(db.set_setting("background_opacity", "-1").await.is_err());
        assert!(db.set_setting("background_opacity", "101").await.is_err());
        assert!(db.set_setting("background_opacity", "half").await.is_err());

        for value in ["0", "20", "40"] {
            db.set_setting("background_blur", value).await.unwrap();
        }
        assert!(db.set_setting("background_blur", "-1").await.is_err());
        assert!(db.set_setting("background_blur", "41").await.is_err());

        db.set_setting("background_opacity", "70").await.unwrap();
        db.set_setting("background_blur", "8").await.unwrap();
        let settings = db.get_settings().await.unwrap();
        assert_eq!(settings.background_opacity, 70);
        assert_eq!(settings.background_blur, 8);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn collapse_reasoning_mode_is_validated() {
        let (dir, db) = temp_db().await;
        for mode in COLLAPSE_REASONING_MODES {
            db.set_setting("collapse_reasoning", mode).await.unwrap();
        }
        assert!(db.set_setting("collapse_reasoning", "true").await.is_err());
        assert!(db.set_setting("collapse_reasoning", "false").await.is_err());
        assert!(db
            .set_setting("collapse_reasoning", "sometimes")
            .await
            .is_err());
        db.set_setting("collapse_reasoning", "always_expanded")
            .await
            .unwrap();
        assert_eq!(
            db.get_settings().await.unwrap().collapse_reasoning,
            "always_expanded"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn system_prompt_and_font_settings_round_trip() {
        let (dir, db) = temp_db().await;
        db.set_setting("system_prompt", "You are $model on $date.")
            .await
            .unwrap();
        db.set_setting("font_family", "\"Fira Code\", monospace")
            .await
            .unwrap();
        db.set_setting("font_scale", "125").await.unwrap();
        let settings = db.get_settings().await.unwrap();
        assert_eq!(settings.system_prompt, "You are $model on $date.");
        assert_eq!(settings.font_family, "\"Fira Code\", monospace");
        assert_eq!(settings.font_scale, 125);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn font_scale_range_is_validated() {
        let (dir, db) = temp_db().await;
        for value in ["80", "100", "150"] {
            db.set_setting("font_scale", value).await.unwrap();
        }
        assert!(db.set_setting("font_scale", "79").await.is_err());
        assert!(db.set_setting("font_scale", "151").await.is_err());
        assert!(db.set_setting("font_scale", "fast").await.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn unknown_setting_is_rejected() {
        let (dir, db) = temp_db().await;
        assert!(db.set_setting("wallpaper", "x").await.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn window_geometry_settings_round_trip() {
        let (dir, db) = temp_db().await;
        assert_eq!(db.get_settings().await.unwrap().window_x, None);
        for (key, value) in [
            ("window_x", "120"),
            ("window_y", "80"),
            ("window_width", "1280"),
            ("window_height", "800"),
        ] {
            db.set_setting(key, value).await.unwrap();
        }
        let settings = db.get_settings().await.unwrap();
        assert_eq!(settings.window_x, Some(120));
        assert_eq!(settings.window_y, Some(80));
        assert_eq!(settings.window_width, Some(1280));
        assert_eq!(settings.window_height, Some(800));
        assert!(db.set_setting("window_width", "wide").await.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
