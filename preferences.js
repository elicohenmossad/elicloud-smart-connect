/** Two tiny preferences. Storage may be missing, blocked or corrupted: never throw. */
const KEYS = { mode: "elicloud.mode", theme: "elicloud.theme" };
const ALLOWED = { mode: ["auto", "manual"], theme: ["system", "light", "dark"] };
const DEFAULTS = { mode: "auto", theme: "system" };

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPreference(name, store = storage()) {
  try {
    const value = store?.getItem(KEYS[name]);
    return ALLOWED[name].includes(value) ? value : DEFAULTS[name];
  } catch {
    return DEFAULTS[name];
  }
}

export function savePreference(name, value, store = storage()) {
  if (!ALLOWED[name]?.includes(value)) return false;
  try {
    store.setItem(KEYS[name], value);
    return true;
  } catch {
    return false;
  }
}
