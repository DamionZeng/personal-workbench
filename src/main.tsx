import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { PetApp } from "./components/PetApp";
import "./styles.css";

let label = "main";
try {
  if ((window as any).__TAURI_INTERNALS__) {
    label = getCurrentWindow().label;
  }
} catch {
  label = "main";
}
if (label === "pet") {
  document.documentElement.classList.add("pet-window");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{label === "pet" ? <PetApp /> : <App />}</React.StrictMode>
);
