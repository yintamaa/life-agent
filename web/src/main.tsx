import { pairedPhone } from "./packages/phone";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { isMock } from "./api";
import "./styles.css";
import "./workbench.css";
import "./components/SessionList.css";
import "./workspace.css";
import "./packages/composer/composer.css";
import "./desk-preview.css";
import "./pairing.css";

import { initAppearance } from "./packages/appearance";

initAppearance();

// Service worker = Web Push only (approvals / task results on any device).
if ("serviceWorker" in navigator && !isMock() && !pairedPhone()) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch((e) => console.warn("[life-agent] SW", e));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
