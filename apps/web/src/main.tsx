import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./notify/homeScreen";
import "./notify/badge";
import "./launch/launch";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/shell.css";

// The worker only shows notifications. It caches nothing and does not touch page loads,
// so it can't keep a phone on an old version. Registering it replaces any older worker.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
