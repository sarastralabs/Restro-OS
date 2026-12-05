import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Button, ErrorText, Logo } from "../components/ui";
import { api } from "../lib/api";
import { colors } from "../lib/config";
import { getJSON, setJSON } from "../lib/storage";
import type { Staff } from "../lib/types";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"];
const LAST_ID_KEY = "restro.lastWaiterId";

/**
 * Waiter sign-in: Waiter ID + PIN. The Waiter ID says everything else:
 * 881001 = restaurant 88, outlet 1, waiter 001. No restaurant setup on the phone.
 */
export function PinScreen({ onSignedIn }: { onSignedIn: (token: string, staff: Staff) => void }) {
  const [waiterId, setWaiterId] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Shared phones usually have the same waiter: remember the last Waiter ID (never the PIN).
  useEffect(() => {
    getJSON<string>(LAST_ID_KEY).then((id) => id && setWaiterId(id));
  }, []);

  function press(k: string) {
    if (Platform.OS !== "web") Haptics.selectionAsync().catch(() => {});
    setError(null);
    setPin((p) => (k === "clear" ? "" : k === "back" ? p.slice(0, -1) : (p + k).slice(0, 4)));
  }

  // The 4th digit signs in once the Waiter ID is filled in (a wrong PIN clears the pad).
  useEffect(() => {
    if (pin.length === 4 && waiterId.trim() && !busy) signIn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  async function signIn() {
    setBusy(true);
    try {
      const r = await api<{ token: string; user: Staff }>("/auth/pin-login", {
        method: "POST",
        body: { staffCode: waiterId.trim(), pin, device: "mobile" },
      });
      await setJSON(LAST_ID_KEY, waiterId.trim());
      onSignedIn(r.token, r.user);
    } catch (e) {
      setError((e as Error).message);
      setPin("");
      if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  const ready = /^\d{4,12}$/.test(waiterId.trim()) && pin.length >= 4;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={st.wrap} keyboardShouldPersistTaps="handled">
        <Logo />
        <Text style={st.h1}>Waiter sign in</Text>
        <Text style={st.sub}>Use the Waiter ID your manager gave you, e.g. 881001.</Text>

        <Text style={st.label}>Waiter ID</Text>
        <TextInput
          value={waiterId}
          onChangeText={(v) => { setWaiterId(v.replace(/\D/g, "").slice(0, 12)); setError(null); }}
          keyboardType="number-pad"
          placeholder="881001"
          placeholderTextColor={colors.muted}
          style={st.idInput}
          accessibilityLabel="Waiter ID"
          maxLength={12}
        />

        <Text style={[st.label, { marginTop: 18 }]}>PIN</Text>
        <View style={st.dots} accessibilityLabel={`${pin.length} digits entered`}>
          {/* PINs are 4 digits. */}
          {Array.from({ length: 4 }, (_, i) => (
            <View key={i} style={[st.dot, { backgroundColor: i < pin.length ? colors.ink : "#d6d3d1" }]} />
          ))}
        </View>
        <ErrorText message={error} />

        <View style={st.pad}>
          {KEYS.map((k) => (
            <Pressable
              key={k}
              accessibilityRole="button"
              accessibilityLabel={k === "back" ? "Delete" : k === "clear" ? "Clear" : k}
              onPress={() => press(k)}
              style={({ pressed }) => [st.key, k.length > 1 && st.keyMuted, pressed && { backgroundColor: "#f5f5f4" }]}
            >
              <Text style={[st.keyText, k.length > 1 && { fontSize: 14, color: colors.muted }]}>{k === "back" ? "⌫" : k === "clear" ? "Clear" : k}</Text>
            </Pressable>
          ))}
        </View>

        <Button title="Sign in" onPress={signIn} busy={busy} disabled={!ready} style={{ marginTop: 8 }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  wrap: { padding: 24, paddingTop: 40, maxWidth: 440, width: "100%", alignSelf: "center", flexGrow: 1 },
  h1: { fontSize: 24, fontWeight: "700", color: colors.ink, marginTop: 28 },
  sub: { color: colors.muted, marginTop: 4, marginBottom: 20, lineHeight: 20 },
  label: { fontSize: 13, fontWeight: "600", color: "#44403c", marginBottom: 6 },
  idInput: {
    borderWidth: 1, borderColor: "#d6d3d1", borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14,
    fontSize: 24, letterSpacing: 4, textAlign: "center", backgroundColor: "#fff", color: colors.ink, fontWeight: "600",
  },
  dots: { flexDirection: "row", justifyContent: "center", gap: 12, marginVertical: 12 },
  dot: { width: 14, height: 14, borderRadius: 7 },
  pad: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 10, marginBottom: 8 },
  key: { width: "31.5%", height: 58, borderRadius: 14, backgroundColor: "#fff", borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  keyMuted: { backgroundColor: "transparent", borderColor: "transparent" },
  keyText: { fontSize: 24, fontWeight: "500", color: colors.ink },
});
