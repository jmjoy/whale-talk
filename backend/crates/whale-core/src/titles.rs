use crate::api;
use crate::db::HistoryEntry;
use crate::{Result, SecretStore};

const SAMPLE_LIMIT: usize = 4000;

pub fn build_sample(history: &[HistoryEntry]) -> String {
    let mut sample = String::new();
    for entry in history.iter().take(4) {
        if entry.role == "user" || entry.role == "assistant" {
            if !sample.is_empty() {
                sample.push('\n');
            }
            sample.push_str(&entry.text);
        }
        if sample.chars().count() >= SAMPLE_LIMIT {
            break;
        }
    }
    sample.chars().take(SAMPLE_LIMIT).collect()
}

pub async fn summarize(
    client: &reqwest::Client,
    secrets: &SecretStore,
    base_url: &str,
    model: &str,
    language: &str,
    history: &[HistoryEntry],
) -> Result<String> {
    let key = secrets
        .get_api_key()
        .await?
        .ok_or(crate::Error::NoApiKey)?;
    let sample = build_sample(history);
    if sample.trim().is_empty() {
        return Ok(String::new());
    }
    api::summarize_title(client, &key, base_url, model, language, &sample).await
}
