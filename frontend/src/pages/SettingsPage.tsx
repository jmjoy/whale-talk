import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  LogOut,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";

import { quitApp } from "../lib/api";
import { BACKGROUND_PRESET_GRADIENTS } from "../lib/background";
import { useAppStore } from "../stores/AppStore";
import { Select } from "../components/Select";
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_PRESETS,
  COLLAPSE_REASONING_MODES,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  PET_SCALE_STEP,
  THEME_PREFERENCES,
  type BackgroundPreset,
  type CollapseReasoningMode,
  type ThemePreference,
} from "../types";

const THEME_LABELS: Record<ThemePreference, string> = {
  system: "settings.themeSystem",
  light: "settings.themeLight",
  dark: "settings.themeDark",
};

const PRESET_LABELS: Record<BackgroundPreset, string> = {
  none: "settings.presetNone",
  aurora: "settings.presetAurora",
  dusk: "settings.presetDusk",
  ocean: "settings.presetOcean",
  mono: "settings.presetMono",
};

const COLLAPSE_REASONING_LABELS: Record<CollapseReasoningMode, string> = {
  always_collapsed: "settings.collapseAlways",
  collapsed_after_done: "settings.collapseAfterDone",
  always_expanded: "settings.collapseNever",
};

export function SettingsPage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const {
    settings,
    apiKeyStatus,
    apiKeyError,
    saveSetting,
    setPetEnabled,
    saveApiKey,
    removeApiKey,
  } = useAppStore();
  const [apiKey, setApiKey] = useState("");
  const [revealKey, setRevealKey] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const defaultSystemPrompt = t("settings.systemPromptDefault");
  const [systemPromptDraft, setSystemPromptDraft] = useState(
    () => settings.system_prompt || defaultSystemPrompt,
  );
  const [fontFamilyDraft, setFontFamilyDraft] = useState(settings.font_family);
  const [apiBaseUrlDraft, setApiBaseUrlDraft] = useState(settings.api_base_url);

  useEffect(() => {
    setSystemPromptDraft(settings.system_prompt || defaultSystemPrompt);
  }, [settings.system_prompt, defaultSystemPrompt]);

  useEffect(() => {
    setFontFamilyDraft(settings.font_family);
  }, [settings.font_family]);

  useEffect(() => {
    setApiBaseUrlDraft(settings.api_base_url);
  }, [settings.api_base_url]);

  const handleSaveKey = async () => {
    if (!apiKey.trim()) return;
    await saveApiKey(apiKey.trim());
    setApiKey("");
    setRevealKey(false);
    setSavedMessage(t("settings.apiKeySaved"));
    window.setTimeout(() => setSavedMessage(null), 2500);
  };

  const commitSystemPrompt = () => {
    if (systemPromptDraft !== settings.system_prompt) {
      void saveSetting("system_prompt", systemPromptDraft);
    }
  };

  const resetSystemPrompt = () => {
    const fallback = t("settings.systemPromptDefault");
    setSystemPromptDraft(fallback);
    void saveSetting("system_prompt", fallback);
  };

  const commitFontFamily = () => {
    if (fontFamilyDraft !== settings.font_family) {
      void saveSetting("font_family", fontFamilyDraft);
    }
  };

  const commitApiBaseUrl = () => {
    const trimmed = apiBaseUrlDraft.trim();
    if (trimmed !== settings.api_base_url) {
      void saveSetting("api_base_url", trimmed);
      setSavedMessage(t("settings.apiBaseUrlSaved"));
      window.setTimeout(() => setSavedMessage(null), 2500);
    }
  };

  return (
    <main className="settings-page">
      <div className="settings-inner">
        <header className="settings-header">
          <button className="button" onClick={onBack}>
            <ArrowLeft size={16} />
            {t("settings.back")}
          </button>
          <h1>{t("settings.title")}</h1>
        </header>

        <section className="settings-section">
          <h2>
            <KeyRound size={16} />
            {t("settings.api")}
          </h2>
          {apiKeyError ? <div className="settings-error">{apiKeyError}</div> : null}

          <div className="settings-row settings-row-stack">
            <span className="settings-row-label">
              <span>{t("settings.apiBaseUrl")}</span>
              <span className="settings-row-hint">{t("settings.apiBaseUrlHint")}</span>
            </span>
            <input
              type="text"
              className="font-family-input"
              value={apiBaseUrlDraft}
              placeholder={t("settings.apiBaseUrlPlaceholder")}
              aria-label={t("settings.apiBaseUrl")}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setApiBaseUrlDraft(event.target.value)}
              onBlur={commitApiBaseUrl}
            />
          </div>

          <div className="settings-row settings-row-stack">
            <span className="settings-row-label">
              <span>{t("settings.apiKey")}</span>
            </span>
            <div className="api-key-status">
              {apiKeyStatus ? t("settings.apiKeySaved") : t("settings.apiKeyNotSet")}
            </div>
            <div className="api-key-row">
              <div className="api-key-field">
                <input
                  type={revealKey ? "text" : "password"}
                  value={apiKey}
                  placeholder={t("settings.apiKeyPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setApiKey(event.target.value)}
                />
                <button
                  type="button"
                  className="api-key-reveal"
                  title={revealKey ? t("settings.hideApiKey") : t("settings.showApiKey")}
                  aria-label={revealKey ? t("settings.hideApiKey") : t("settings.showApiKey")}
                  onClick={() => setRevealKey((value) => !value)}
                >
                  {revealKey ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              <button
                className="button is-primary"
                onClick={() => void handleSaveKey()}
                disabled={!apiKey.trim()}
              >
                {t("settings.saveApiKey")}
              </button>
              <button className="button is-danger" onClick={() => void removeApiKey()}>
                <Trash2 size={15} />
                {t("settings.clearApiKey")}
              </button>
            </div>
            {savedMessage ? <div className="settings-ok">{savedMessage}</div> : null}
          </div>
        </section>

        <section className="settings-section">
          <h2>
            <Palette size={16} />
            {t("settings.appearance")}
          </h2>
          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.theme")}</span>
              <span className="settings-row-hint">{t("settings.themeHint")}</span>
            </span>
            <div className="settings-row-control">
              <Select
                value={settings.theme}
                options={THEME_PREFERENCES.map((theme) => ({
                  value: theme,
                  label: t(THEME_LABELS[theme]),
                }))}
                aria-label={t("settings.theme")}
                onChange={(theme) => void saveSetting("theme", theme)}
              />
            </div>
          </div>

          <div className="settings-row settings-row-stack">
            <span className="settings-row-label">
              <span>{t("settings.backgroundPreset")}</span>
            </span>
            <div className="preset-grid">
              {BACKGROUND_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`preset-swatch ${
                    settings.background_preset === preset ? "is-active" : ""
                  }`}
                  style={{
                    backgroundImage: BACKGROUND_PRESET_GRADIENTS[preset] || undefined,
                    backgroundColor: preset === "none" ? "var(--surface-3)" : undefined,
                  }}
                  title={t(PRESET_LABELS[preset])}
                  aria-pressed={settings.background_preset === preset}
                  onClick={() => void saveSetting("background_preset", preset)}
                >
                  {settings.background_preset === preset ? (
                    <span className="preset-swatch-check">
                      <Check size={11} />
                    </span>
                  ) : null}
                  <span className="preset-swatch-name">{t(PRESET_LABELS[preset])}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.backgroundOpacity")}</span>
              <span className="settings-row-hint">{t("settings.backgroundOpacityHint")}</span>
            </span>
            <div className="settings-row-control slider-row">
              <input
                className="slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={settings.background_opacity}
                aria-label={t("settings.backgroundOpacity")}
                onChange={(event) =>
                  void saveSetting("background_opacity", Number(event.target.value))
                }
              />
              <span className="slider-value">{settings.background_opacity}%</span>
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.backgroundBlur")}</span>
              <span className="settings-row-hint">{t("settings.backgroundBlurHint")}</span>
            </span>
            <div className="settings-row-control slider-row">
              <input
                className="slider"
                type="range"
                min={0}
                max={BACKGROUND_BLUR_MAX}
                step={1}
                value={settings.background_blur}
                aria-label={t("settings.backgroundBlur")}
                onChange={(event) => void saveSetting("background_blur", Number(event.target.value))}
              />
              <span className="slider-value">{settings.background_blur}px</span>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <h2>
            <SlidersHorizontal size={16} />
            {t("settings.general")}
          </h2>
          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.language")}</span>
            </span>
            <div className="settings-row-control">
              <Select
                value={settings.language}
                options={[
                  { value: "auto", label: t("settings.languageAuto") },
                  { value: "zh-CN", label: t("settings.languageZh") },
                  { value: "en", label: t("settings.languageEn") },
                ]}
                aria-label={t("settings.language")}
                onChange={(language) => void saveSetting("language", language)}
              />
            </div>
          </div>
          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.collapseReasoning")}</span>
              <span className="settings-row-hint">{t("settings.collapseReasoningHint")}</span>
            </span>
            <div className="settings-row-control">
              <Select
                value={settings.collapse_reasoning}
                options={COLLAPSE_REASONING_MODES.map((mode) => ({
                  value: mode,
                  label: t(COLLAPSE_REASONING_LABELS[mode]),
                }))}
                aria-label={t("settings.collapseReasoning")}
                onChange={(mode) => void saveSetting("collapse_reasoning", mode)}
              />
            </div>
          </div>

          <div className="settings-row settings-row-stack">
            <span className="settings-row-label">
              <span>{t("settings.systemPrompt")}</span>
              <span className="settings-row-hint">{t("settings.systemPromptVariablesHint")}</span>
            </span>
            <textarea
              className="system-prompt-input"
              rows={4}
              value={systemPromptDraft}
              placeholder={t("settings.systemPromptPlaceholder")}
              aria-label={t("settings.systemPrompt")}
              onChange={(event) => setSystemPromptDraft(event.target.value)}
              onBlur={commitSystemPrompt}
            />
            <div className="settings-row-control">
              <button type="button" className="button" onClick={resetSystemPrompt}>
                <RotateCcw size={14} />
                {t("settings.systemPromptReset")}
              </button>
            </div>
          </div>

          <div className="settings-row settings-row-stack">
            <span className="settings-row-label">
              <span>{t("settings.fontFamily")}</span>
              <span className="settings-row-hint">{t("settings.fontFamilyHint")}</span>
            </span>
            <input
              type="text"
              className="font-family-input"
              value={fontFamilyDraft}
              placeholder={t("settings.fontFamilyPlaceholder")}
              aria-label={t("settings.fontFamily")}
              onChange={(event) => setFontFamilyDraft(event.target.value)}
              onBlur={commitFontFamily}
            />
          </div>

          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.fontScale")}</span>
            </span>
            <div className="settings-row-control slider-row">
              <input
                className="slider"
                type="range"
                min={FONT_SCALE_MIN}
                max={FONT_SCALE_MAX}
                step={FONT_SCALE_STEP}
                value={settings.font_scale}
                aria-label={t("settings.fontScale")}
                onChange={(event) => void saveSetting("font_scale", Number(event.target.value))}
              />
              <span className="slider-value">{settings.font_scale}%</span>
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.petEnabled")}</span>
              <span className="settings-row-hint">{t("settings.petEnabledHint")}</span>
            </span>
            <div className="settings-row-control">
              <label className="switch">
                <input
                  type="checkbox"
                  checked={settings.pet_enabled}
                  aria-label={t("settings.petEnabled")}
                  onChange={(event) => void setPetEnabled(event.target.checked)}
                />
                <span className="switch-track" />
                <span className="switch-thumb" />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-row-label">
              <span>{t("settings.petScale")}</span>
              <span className="settings-row-hint">{t("settings.petScaleHint")}</span>
            </span>
            <div className="settings-row-control slider-row">
              <input
                className="slider"
                type="range"
                min={PET_SCALE_MIN}
                max={PET_SCALE_MAX}
                step={PET_SCALE_STEP}
                value={settings.pet_scale}
                aria-label={t("settings.petScale")}
                onChange={(event) => void saveSetting("pet_scale", Number(event.target.value))}
              />
              <span className="slider-value">{settings.pet_scale}%</span>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <h2>
            <Info size={16} />
            {t("settings.about")}
          </h2>
          <p className="settings-about">{t("settings.aboutText")}</p>
          <div className="settings-row">
            <div className="settings-row-control">
              <button className="button is-danger" onClick={() => void quitApp()}>
                <LogOut size={15} />
                {t("settings.quit")}
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
