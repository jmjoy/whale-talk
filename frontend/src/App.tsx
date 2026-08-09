import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import { ChatView } from "./components/ChatView";
import { LoadingScreen } from "./components/LoadingScreen";
import { Sidebar } from "./components/Sidebar";
import { buildBackgroundStyle } from "./lib/background";
import { SettingsPage } from "./pages/SettingsPage";
import { AppStoreProvider, useAppStore } from "./stores/AppStore";

function Shell() {
  const [view, setView] = useState<"chat" | "settings">("chat");
  const { settings, initialized } = useAppStore();

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen("show-settings", () => setView("settings"))
      .then((stop) => {
        unlisten = stop;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  const backgroundStyle = buildBackgroundStyle(settings);

  return (
    <div className="app" style={backgroundStyle as React.CSSProperties}>
      <div className="app-bg" aria-hidden="true" />
      <div className="app-scrim" aria-hidden="true" />
      {!initialized ? (
        <LoadingScreen />
      ) : view === "settings" ? (
        <SettingsPage onBack={() => setView("chat")} />
      ) : (
        <>
          <Sidebar onOpenSettings={() => setView("settings")} />
          <ChatView />
        </>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AppStoreProvider>
      <Shell />
    </AppStoreProvider>
  );
}
