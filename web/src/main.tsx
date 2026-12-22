import { pairedPhone, resetPhoneMenuOnLoad } from "./packages/phone";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./workbench.css";
import "./components/SessionList.css";
import "./workspace.css";
import "./packages/composer/composer.css";
import "./pairing.css";

import { english } from "./i18n/en";
import { initLanguage } from "@life-agent/language";
import { initAppearance } from "./packages/appearance";

initLanguage(english);
initAppearance();
resetPhoneMenuOnLoad();

// Service worker = Web Push only (approvals / task results on any device).
if ("serviceWorker" in navigator && !pairedPhone()) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch((e) => console.warn("[life-agent] SW", e));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
