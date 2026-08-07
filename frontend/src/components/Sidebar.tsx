import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageSquarePlus, Search, Settings, Trash2, Waves } from "lucide-react";

import { SESSION_GROUP_LABELS, groupSessionsByDate } from "../lib/time";
import { useAppStore } from "../stores/AppStore";
import type { Session } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { SearchPanel } from "./SearchPanel";

export function Sidebar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useTranslation();
  const {
    sessions,
    activeSessionId,
    searchQuery,
    selectSession,
    createNewSession,
    deleteSession,
    performSearch,
  } = useAppStore();
  const [pendingDelete, setPendingDelete] = useState<Session | null>(null);

  const groups = useMemo(() => groupSessionsByDate(sessions, Date.now()), [sessions]);

  const requestDelete = (session: Session) => {
    // A session with no title has never received a reply (titles are only
    // set by auto-summarization after the first exchange), so it is safe to
    // remove without asking.
    if (!session.title.trim()) {
      void deleteSession(session.id);
      return;
    }
    setPendingDelete(session);
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    void deleteSession(pendingDelete.id);
    setPendingDelete(null);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <Waves size={18} />
        <span>{t("common.appName")}</span>
      </div>

      <div className="sidebar-top">
        <button className="new-chat" onClick={() => void createNewSession()}>
          <MessageSquarePlus size={16} />
          {t("sidebar.newChat")}
        </button>
        <div className="sidebar-search">
          <Search size={15} />
          <input
            className="search-input"
            type="search"
            value={searchQuery}
            placeholder={t("sidebar.searchPlaceholder")}
            onChange={(event) => void performSearch(event.target.value)}
          />
        </div>
      </div>

      {searchQuery.trim() ? (
        <SearchPanel />
      ) : (
        <div className="session-list">
          {sessions.length === 0 ? (
            <div className="empty">{t("sidebar.noSessions")}</div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className="session-group">
                <div className="session-group-label">{t(SESSION_GROUP_LABELS[group.key])}</div>
                {group.sessions.map((session) => (
                  <div
                    key={session.id}
                    className={`session-item ${session.id === activeSessionId ? "active" : ""}`}
                    onClick={() => selectSession(session.id)}
                  >
                    <span className="session-title">{session.title || t("chat.newChat")}</span>
                    <button
                      className="session-delete"
                      title={t("sidebar.deleteSession")}
                      aria-label={t("sidebar.deleteSession")}
                      onClick={(event) => {
                        event.stopPropagation();
                        requestDelete(session);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      )}

      <button className="settings-button" onClick={onOpenSettings}>
        <Settings size={15} />
        {t("sidebar.settings")}
      </button>

      {pendingDelete ? (
        <ConfirmDialog
          title={t("sidebar.deleteSessionTitle")}
          message={t("sidebar.deleteSessionMessage", {
            title: pendingDelete.title || t("chat.newChat"),
          })}
          confirmLabel={t("sidebar.deleteSessionConfirm")}
          cancelLabel={t("sidebar.deleteSessionCancel")}
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}
    </aside>
  );
}
