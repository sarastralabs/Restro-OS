import type { ReactNode } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import { colors } from "../lib/config";
import { useTheme } from "../lib/theme";
import type { FoodType } from "../lib/types";

export function Button({
  title, onPress, variant = "primary", disabled, busy, style,
}: { title: string; onPress: () => void; variant?: "primary" | "secondary" | "ghost" | "green"; disabled?: boolean; busy?: boolean; style?: ViewStyle }) {
  const theme = useTheme();
  const bg = { primary: theme.brand, secondary: colors.card, ghost: "transparent", green: colors.green }[variant];
  const fg = variant === "primary" || variant === "green" ? "#fff" : colors.ink;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
        variant === "secondary" && s.outline,
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, ...rest } = props;
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.muted} style={s.input} {...rest} />
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return <Text accessibilityRole="alert" style={s.error}>{message}</Text>;
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function FoodDot({ type }: { type: FoodType | null }) {
  const c = type === "non_veg" ? colors.red : type === "egg" ? colors.amber : colors.green;
  return (
    <View style={[s.dot, { borderColor: c }]} accessibilityLabel={type === "non_veg" ? "Non-veg" : type === "egg" ? "Egg" : "Veg"}>
      <View style={[s.dotInner, { backgroundColor: c }]} />
    </View>
  );
}

export function Logo() {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {theme.logoUri ? (
        <Image source={{ uri: theme.logoUri }} style={{ width: 30, height: 30, borderRadius: 8 }} accessibilityIgnoresInvertColors />
      ) : (
        <View style={[s.logo, { backgroundColor: theme.brand }]}><Text style={{ color: "#fff", fontWeight: "700" }}>{theme.name[0]}</Text></View>
      )}
      <Text numberOfLines={1} style={{ fontWeight: "600", fontSize: 16, color: colors.ink, flexShrink: 1 }}>{theme.name}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  button: { minHeight: 48, borderRadius: 12, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  outline: { borderWidth: 1, borderColor: colors.line },
  buttonText: { fontSize: 15, fontWeight: "600" },
  label: { fontSize: 13, fontWeight: "500", color: "#44403c", marginBottom: 6 },
  input: { borderWidth: 1, borderColor: "#d6d3d1", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 15, backgroundColor: "#fff", color: colors.ink },
  error: { backgroundColor: "#fef2f2", color: "#b91c1c", padding: 10, borderRadius: 10, fontSize: 13, marginBottom: 12, overflow: "hidden" },
  card: { backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.line, padding: 14 },
  dot: { width: 14, height: 14, borderWidth: 2, borderRadius: 3, alignItems: "center", justifyContent: "center" },
  dotInner: { width: 6, height: 6, borderRadius: 3 },
  logo: { width: 30, height: 30, borderRadius: 8, backgroundColor: colors.brand, alignItems: "center", justifyContent: "center" },
});
