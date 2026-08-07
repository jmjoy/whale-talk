import { useTranslation } from "react-i18next";

import { useAppStore } from "../stores/AppStore";

export function SearchPanel() {
  const { t } = useTranslation();
  const { searchResults, searching, jumpToResult } = useAppStore();

  if (searching) return <div className="search-hint">{t("chat.searching")}</div>;
  if (searchResults.length === 0) return <div className="search-hint">{t("sidebar.noResults")}</div>;

  return (
    <div className="search-results">
      {searchResults.map((result, index) => (
        <button
          key={`${result.kind}-${result.message_id ?? result.session_id}-${index}`}
          className="search-result"
          onClick={() => jumpToResult(result)}
        >
          <div className="search-result-title">
            {result.session_title || t("chat.newChat")}
          </div>
          <div className="search-result-snippet">{result.snippet}</div>
        </button>
      ))}
    </div>
  );
}
