// Abstracción única de almacenamiento; nunca se guardan tokens en URLs. En web usa localStorage del mismo origen.
export const storage = {
  async get(key: string): Promise<string | null> {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  async set(key: string, value: string): Promise<void> {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, value);
  },
  async remove(key: string): Promise<void> {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignora fallos de almacenamiento restringido al limpiar sesión.
    }
  },
};
