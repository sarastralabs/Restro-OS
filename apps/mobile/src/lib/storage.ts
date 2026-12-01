import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

// The session token goes in the device keychain/keystore; on web (dev preview only) it falls back to storage.
const secure = Platform.OS !== "web";

export async function getSecret(key: string): Promise<string | null> {
  return secure ? SecureStore.getItemAsync(key) : AsyncStorage.getItem(key);
}

export async function setSecret(key: string, value: string | null) {
  if (value === null) return secure ? SecureStore.deleteItemAsync(key) : AsyncStorage.removeItem(key);
  return secure ? SecureStore.setItemAsync(key, value) : AsyncStorage.setItem(key, value);
}

export async function getJSON<T>(key: string): Promise<T | null> {
  const raw = await AsyncStorage.getItem(key);
  try {
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export const setJSON = (key: string, value: unknown) =>
  value === null ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, JSON.stringify(value));
