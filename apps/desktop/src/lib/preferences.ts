// The app also runs in a sandboxed, offline sample with storage disabled.
export function preference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Current-session controls still work if storage is unavailable.
  }
}
