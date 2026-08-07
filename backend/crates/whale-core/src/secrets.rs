use oo7::Keyring;

use crate::{Error, Result};

const APP_ATTR: (&str, &str) = ("app", "whale-talk");
const KEY_ATTR: (&str, &str) = ("key", "deepseek_api_key");

pub struct SecretStore {
    keyring: Option<Keyring>,
}

impl SecretStore {
    pub async fn new() -> Result<Self> {
        match Keyring::new().await {
            Ok(keyring) => Ok(Self {
                keyring: Some(keyring),
            }),
            Err(_) => Ok(Self { keyring: None }),
        }
    }

    fn keyring(&self) -> Result<&Keyring> {
        self.keyring
            .as_ref()
            .ok_or(crate::Error::SecretUnavailable)
    }

    pub async fn get_api_key(&self) -> Result<Option<String>> {
        let items = self
            .keyring()?
            .search_items(&[APP_ATTR, KEY_ATTR])
            .await?;
        let Some(item) = items.first() else {
            return Ok(None);
        };
        let secret = item.secret().await?;
        let key = String::from_utf8_lossy(secret.as_bytes()).into_owned();
        Ok(Some(key))
    }

    pub async fn has_api_key(&self) -> Result<bool> {
        Ok(self.get_api_key().await?.is_some())
    }

    pub async fn set_api_key(&self, key: &str) -> Result<()> {
        if key.trim().is_empty() {
            return Err(Error::InvalidArgument("api key must not be empty".into()));
        }
        self.clear_api_key().await?;
        self.keyring()?
            .create_item("鲸语 Whale Talk DeepSeek API Key", &[APP_ATTR, KEY_ATTR], key, true)
            .await?;
        Ok(())
    }

    pub async fn clear_api_key(&self) -> Result<()> {
        let items = self
            .keyring()?
            .search_items(&[APP_ATTR, KEY_ATTR])
            .await?;
        for item in items {
            item.delete().await?;
        }
        Ok(())
    }
}
