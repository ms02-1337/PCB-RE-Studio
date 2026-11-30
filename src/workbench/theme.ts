// Workbench theme preference, persisted in localStorage (shared by every
// window of the app on a given origin).

export type Theme = "dark" | "light";
export const themeKey = "pcb-re-studio.theme";

export function savedTheme(): Theme {
  try {
    return localStorage.getItem(themeKey) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}
