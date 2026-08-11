use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedSender;

use crate::{Error, Result};

pub const DEEPSEEK_RESPONSES_URL: &str = "https://api.deepseek.com/responses";

/// Builds the `/responses` endpoint from a configurable base URL. An empty or
/// whitespace-only `base_url` falls back to `DEEPSEEK_RESPONSES_URL`. A
/// trailing slash is trimmed so `https://api.deepseek.com/` and
/// `https://api.deepseek.com` behave identically.
pub fn responses_url(base_url: &str) -> String {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return DEEPSEEK_RESPONSES_URL.to_string();
    }
    format!("{}/responses", trimmed.trim_end_matches('/'))
}

#[derive(Debug, Clone)]
pub struct ChatConfig {
    pub model: String,
    pub reasoning_effort: String,
    pub web_search: bool,
    /// System prompt sent as the top-level `instructions` field. `None` or an
    /// empty string omits the field entirely.
    pub instructions: Option<String>,
}

#[derive(Debug, Clone)]
pub enum ApiEvent {
    ReasoningDelta(String),
    TextDelta(String),
    SearchStatus(String),
    Completed(Value),
    Failed(String),
}

pub fn build_chat_request(config: &ChatConfig, input: &[Value]) -> Value {
    let mut body = json!({
        "model": config.model,
        "input": input,
        "reasoning": { "effort": config.reasoning_effort },
        "stream": true,
    });
    if config.web_search {
        body["tools"] = json!([{ "type": "web_search" }]);
    }
    if let Some(instructions) = config.instructions.as_deref()
        && !instructions.is_empty()
    {
        body["instructions"] = json!(instructions);
    }
    body
}

pub async fn stream_chat(
    client: &reqwest::Client,
    api_key: &str,
    base_url: &str,
    config: &ChatConfig,
    input: &[Value],
    tx: UnboundedSender<ApiEvent>,
) -> Result<()> {
    let body = build_chat_request(config, input);
    let url = responses_url(base_url);
    let mut response = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await?;

    if response.status().as_u16() == 400
        && input
            .iter()
            .any(|item| item.get("type").and_then(Value::as_str) == Some("web_search_call"))
    {
        let filtered: Vec<Value> = input
            .iter()
            .filter(|item| {
                item.get("type").and_then(Value::as_str) != Some("web_search_call")
                    && item.get("type").and_then(Value::as_str) != Some("web_search_tool_result")
            })
            .cloned()
            .collect();
        let retry_body = build_chat_request(config, &filtered);
        response = client
            .post(&url)
            .bearer_auth(api_key)
            .json(&retry_body)
            .send()
            .await?;
    }

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let mut text = response.text().await.unwrap_or_default();
        if text.len() > 1000 {
            text.truncate(1000);
        }
        return Err(Error::Api { status, body: text });
    }

    let mut stream = response.bytes_stream();
    let mut buffer = SseBuffer::default();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        let mut events = Vec::new();
        buffer.push(&chunk, &mut events);
        for data in events {
            if let Some(terminal) = handle_event(&data, &tx)? {
                return handle_terminal(terminal, tx);
            }
        }
    }

    let mut events = Vec::new();
    buffer.flush(&mut events);
    for data in events {
        if let Some(terminal) = handle_event(&data, &tx)? {
            return handle_terminal(terminal, tx);
        }
    }
    Err(Error::StreamEnded)
}

enum Terminal {
    Completed(Value),
    Failed(String),
}

fn handle_event(data: &str, tx: &UnboundedSender<ApiEvent>) -> Result<Option<Terminal>> {
    let value: Value = match serde_json::from_str(data) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    let event = value
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match event {
        "response.reasoning_text.delta" => {
            if let Some(delta) = value.get("delta").and_then(Value::as_str) {
                let _ = tx.send(ApiEvent::ReasoningDelta(delta.to_string()));
            }
            Ok(None)
        }
        "response.output_text.delta" => {
            if let Some(delta) = value.get("delta").and_then(Value::as_str) {
                let _ = tx.send(ApiEvent::TextDelta(delta.to_string()));
            }
            Ok(None)
        }
        "response.web_search_call.in_progress"
        | "response.web_search_call.searching"
        | "response.web_search_call.completed" => {
            let status = event.rsplit('.').next().unwrap_or("searching").to_string();
            let _ = tx.send(ApiEvent::SearchStatus(status));
            Ok(None)
        }
        "response.completed" | "response.incomplete" => {
            let output = value.get("response").cloned().unwrap_or(value);
            Ok(Some(Terminal::Completed(output)))
        }
        "response.failed" => {
            let message = extract_error(&value);
            Ok(Some(Terminal::Failed(message)))
        }
        _ => Ok(None),
    }
}

fn handle_terminal(terminal: Terminal, tx: UnboundedSender<ApiEvent>) -> Result<()> {
    match terminal {
        Terminal::Completed(output) => {
            let _ = tx.send(ApiEvent::Completed(output));
            Ok(())
        }
        Terminal::Failed(message) => {
            let _ = tx.send(ApiEvent::Failed(message.clone()));
            Err(Error::StreamFailed(message))
        }
    }
}

fn extract_error(value: &Value) -> String {
    value
        .get("error")
        .and_then(|e| {
            e.get("message")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .or_else(|| {
            value
                .get("error")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| "response failed".into())
}

pub async fn summarize_title(
    client: &reqwest::Client,
    api_key: &str,
    base_url: &str,
    model: &str,
    language: &str,
    sample: &str,
) -> Result<String> {
    let instruction = if language.starts_with("zh") {
        "请用简体中文把这段对话总结为一个不超过40字的会话标题，只输出标题本身，不要引号、标点或解释。"
    } else {
        "Summarize this conversation into an English session title of at most 40 characters. Output only the title, with no quotes, punctuation, or explanation."
    };
    let body = json!({
        "model": model,
        "instructions": instruction,
        "input": [{
            "role": "user",
            "content": [{ "type": "input_text", "text": sample }]
        }],
        "reasoning": { "effort": "none" },
        "max_output_tokens": 64,
        "stream": false
    });
    let response = client
        .post(responses_url(base_url))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let mut text = response.text().await.unwrap_or_default();
        if text.len() > 1000 {
            text.truncate(1000);
        }
        return Err(Error::Api { status, body: text });
    }
    let value: Value = response.json().await?;
    let title = extract_output_text(&value)
        .ok_or_else(|| Error::InvalidArgument("model returned no title".into()))?;
    Ok(clean_title(&title))
}

fn extract_output_text(value: &Value) -> Option<String> {
    if let Some(text) = value.get("output_text").and_then(Value::as_str) {
        return Some(text.to_string());
    }
    let output = value.get("output")?.as_array()?;
    for item in output {
        if item.get("type").and_then(Value::as_str) == Some("message") {
            if let Some(content) = item.get("content").and_then(Value::as_array) {
                for part in content {
                    if part.get("type").and_then(Value::as_str) == Some("output_text")
                        && let Some(text) = part.get("text").and_then(Value::as_str)
                    {
                        return Some(text.to_string());
                    }
                }
            }
        } else if let Some(text) = item.get("text").and_then(Value::as_str) {
            return Some(text.to_string());
        }
    }
    None
}

fn clean_title(raw: &str) -> String {
    let mut title = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_string();
    if title.starts_with("```") {
        title = title
            .lines()
            .filter(|l| !l.starts_with("```"))
            .collect::<Vec<_>>()
            .join(" ");
    }
    title.chars().take(40).collect()
}

#[derive(Default)]
struct SseBuffer {
    buf: Vec<u8>,
}

impl SseBuffer {
    fn push(&mut self, chunk: &[u8], out: &mut Vec<String>) {
        self.buf.extend_from_slice(chunk);
        self.drain_events(out);
    }

    fn flush(&mut self, out: &mut Vec<String>) {
        if !self.buf.is_empty() {
            let block = std::mem::take(&mut self.buf);
            if let Some(data) = extract_data(&block) {
                out.push(data);
            }
        }
    }

    fn drain_events(&mut self, out: &mut Vec<String>) {
        loop {
            let end = find_event_end(&self.buf);
            let Some(end) = end else { break };
            let block: Vec<u8> = self.buf.drain(..end).collect();
            if let Some(data) = extract_data(&block) {
                out.push(data);
            }
        }
    }
}

fn find_event_end(buf: &[u8]) -> Option<usize> {
    let lf = buf.windows(2).position(|w| w == b"\n\n").map(|i| i + 2);
    let crlf = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4);
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn extract_data(block: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(block);
    let mut data_lines = Vec::new();
    for line in text.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim().to_string());
        }
    }
    if data_lines.is_empty() {
        return None;
    }
    let data = data_lines.join("\n");
    if data == "[DONE]" { None } else { Some(data) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_parser_handles_crlf_and_partial_chunks() {
        let mut parser = SseBuffer::default();
        let mut out = Vec::new();
        parser.push(
            b"event: x\r\ndata: {\"type\":\"a\"}\r\n\r\ndata: {\"ty",
            &mut out,
        );
        assert_eq!(out.len(), 1);
        parser.push(b"pe\":\"b\"}\n\n", &mut out);
        assert_eq!(out, vec!["{\"type\":\"a\"}", "{\"type\":\"b\"}"]);
    }

    #[test]
    fn request_body_respects_web_search() {
        let config = ChatConfig {
            model: "deepseek-v4-flash".into(),
            reasoning_effort: "none".into(),
            web_search: true,
            instructions: None,
        };
        let body = build_chat_request(&config, &[json!({"role":"user","content":"hi"})]);
        assert_eq!(body["tools"][0]["type"], "web_search");
        assert_eq!(body["reasoning"]["effort"], "none");

        let off = ChatConfig {
            web_search: false,
            ..config
        };
        assert!(build_chat_request(&off, &[]).get("tools").is_none());
    }

    #[test]
    fn request_body_includes_instructions_when_present() {
        let config = ChatConfig {
            model: "deepseek-v4-flash".into(),
            reasoning_effort: "high".into(),
            web_search: false,
            instructions: Some("You are a helpful assistant.".into()),
        };
        let body = build_chat_request(&config, &[]);
        assert_eq!(body["instructions"], "You are a helpful assistant.");
    }

    #[test]
    fn request_body_omits_instructions_when_absent_or_empty() {
        let none_config = ChatConfig {
            model: "deepseek-v4-flash".into(),
            reasoning_effort: "high".into(),
            web_search: false,
            instructions: None,
        };
        assert!(
            build_chat_request(&none_config, &[])
                .get("instructions")
                .is_none()
        );

        let empty_config = ChatConfig {
            instructions: Some(String::new()),
            ..none_config
        };
        assert!(
            build_chat_request(&empty_config, &[])
                .get("instructions")
                .is_none()
        );
    }

    #[test]
    fn title_cleaning() {
        assert_eq!(clean_title("\"Hello World\""), "Hello World");
        assert_eq!(clean_title("```\n标题\n```"), "标题");
    }

    #[test]
    fn responses_url_joins_base_and_endpoint() {
        assert_eq!(responses_url(""), "https://api.deepseek.com/responses");
        assert_eq!(responses_url("  "), "https://api.deepseek.com/responses");
        assert_eq!(
            responses_url("https://api.deepseek.com"),
            "https://api.deepseek.com/responses"
        );
        assert_eq!(
            responses_url("https://api.deepseek.com/"),
            "https://api.deepseek.com/responses"
        );
        assert_eq!(
            responses_url("https://relay.example.com/v1"),
            "https://relay.example.com/v1/responses"
        );
    }
}
