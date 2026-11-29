import * as SecureStore from "expo-secure-store";

// Almacenamiento seguro en nativo; la eliminación nunca debe bloquear un cierre de sesión.
export const storage = {
  get: (key: string): Promise<string | null> => SecureStore.getItemAsync(key),
  set: (key: string, value: string): Promise<void> =>
    SecureStore.setItemAsync(key, value),
  remove: async (key: string): Promise<void> => {
    try {
      await SecureStore.deleteItemAsync(key);
    } catch {
      // Evita que un fallo transitorio del keystore impida cerrar sesión localmente.
    }
  },
};
