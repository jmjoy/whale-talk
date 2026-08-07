pub mod api;
pub mod db;
pub mod secrets;
pub mod titles;

pub use db::{AppSettings, ChatMessage, Database, HistoryEntry, SearchResult, Session};
pub use secrets::SecretStore;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("secret service error: {0}")]
    Secret(#[from] oo7::Error),
    #[error("api error {status}: {body}")]
    Api { status: u16, body: String },
    #[error("stream ended without a terminal event")]
    StreamEnded,
    #[error("deepseek stream failed: {0}")]
    StreamFailed(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("no api key configured")]
    NoApiKey,
    #[error("system secret service is unavailable")]
    SecretUnavailable,
    #[error("task error: {0}")]
    Task(#[from] tokio::task::JoinError),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}
