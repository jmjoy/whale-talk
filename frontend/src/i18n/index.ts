import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./en.json";
import zhCN from "./zh-CN.json";

export type LanguagePreference = "auto" | "zh-CN" | "en";

let detectedSystemLocale: string | null = null;

export function setSystemLocale(locale: string | null): void {
  detectedSystemLocale = locale;
}

export function resolveLanguage(preference: string): string {
  if (preference === "auto") {
    const candidate = (detectedSystemLocale ?? navigator.language).toLowerCase();
    return candidate.startsWith("zh") ? "zh-CN" : "en";
  }
  return preference;
}

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    "zh-CN": { translation: zhCN },
  },
  lng: "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export default i18n;
