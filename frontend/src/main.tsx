import React from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import "./i18n";
import { applyTheme, resolveTheme, systemPrefersDark } from "./lib/theme";
import "./styles/index.css";

// Colour tokens are keyed on html[data-theme], so the attribute must exist
// before the first paint. The store corrects it once settings are loaded.
applyTheme(resolveTheme("system", systemPrefersDark()));

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
