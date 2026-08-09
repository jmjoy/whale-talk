import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";

/** Full-window overlay shown while the app loads its database on startup. */
export function LoadingScreen() {
  const { t } = useTranslation();
  return (
    <div className="loading-screen">
      <Loader2 className="spinner" size={22} />
      <span>{t("common.loading")}</span>
    </div>
  );
}
