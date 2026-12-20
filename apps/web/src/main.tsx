import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import {
  applyAppearanceTheme,
  readAppearancePreference,
  resolveAppearance,
} from "./appearance";
import "./index.css";

applyAppearanceTheme(
  document.documentElement,
  resolveAppearance(
    readAppearancePreference(),
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  ),
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
