import { useSyncExternalStore } from "react";
import { Languages } from "lucide-react";
import { selectLanguage, snapshot, subscribe } from "./locale";
import "./language.css";

export { initLanguage, isEnglish, locale, tr, type Catalog, type Language } from "./locale";

// Subscribe once at the app root as well, so changing the language updates
// the existing component tree without reloading or resetting local state.
export const useLanguage = () => useSyncExternalStore(subscribe, snapshot, snapshot);

export function LanguageButton() {
  const target = useLanguage().language === "en" ? "zh-CN" : "en";
  const label = target === "en" ? "Switch to English" : "切换到中文";
  return <button type="button" className="language-toggle" lang={target}
    title={label} aria-label={label} onClick={() => selectLanguage(target)}>
    <Languages size={16} aria-hidden/><span>{target === "en" ? "EN" : "中"}</span>
  </button>;
}

export function LanguageNotice() {
  const { language, temporary } = useLanguage();
  if (!temporary) return null;
  return <div role="status" className="language-notice">
    {language === "en" ? "Language changed for this tab only." : "语言仅在本页生效，未能保存。"}
    <button type="button" onClick={() => selectLanguage(language)}>
      {language === "en" ? "Retry saving" : "重试保存"}
    </button>
  </div>;
}
