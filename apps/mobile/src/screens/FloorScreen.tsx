import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Button, ErrorText, Logo } from "../components/ui";
import { useTheme } from "../lib/theme";
import { api } from "../lib/api";
import { colors, inr } from "../lib/config";
import { useLive } from "../lib/live";
import type { Floor, FloorTable, Staff } from "../lib/types";
import { REQUEST_LABEL, minutesAgo } from "../lib/types";

export type OpenTarget = { orderId: string; tableName: string } | { tableId: string; tableName: string };

/** The waiter's home: live table map, guest calls, QR items to accept, food ready to serve. */
export function FloorScreen({ staff, outletId, onOpen, onSignOut }: {
  staff: Staff;
  outletId: string;
  onOpen: (t: OpenTarget) => void;
  onSignOut: () => void;
}) {
  const [floor, setFloor] = useState<Floor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const attention = useRef(-1);

  const load = useCallback(async () => {
    try {
      const f = await api<Floor>(`/orders/floor?outletId=${outletId}`);
      // Buzz for guest requests and for food that just became ready.
      const n = f.requests.length + f.tables.reduce((s, t) => s + t.ready_items, 0);
      if (attention.current >= 0 && n > attention.current && Platform.OS !== "web") {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      }
      attention.current = n;
      setFloor(f);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);

  useEffect(() => { load(); }, [load]);
  useLive(load);

  async function resolve(id: string) {
    await api(`/orders/requests/${id}/resolve`, { method: "POST" }).catch(() => {});
    load();
  }

  const areas = [...new Set(floor?.tables.map((t) => t.area))];

  return (
    <View style={{ flex: 1 }}>
      <View style={st.header}>
        <View style={{ flexShrink: 1, gap: 4 }}>
          <Logo />
          <Text style={st.muted}>Hi {staff.name.split(" ")[0]}{staff.staffCode ? ` (${staff.staffCode})` : ""} · {floor?.outlet.name ?? ""}</Text>
        </View>
        <Button title="Sign out" variant="ghost" onPress={onSignOut} />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        <ErrorText message={error} />

        {floor?.requests.map((r) => (
          <View key={r.id} style={st.request}>
            <Text style={{ flex: 1, color: colors.ink }}>
              <Text style={{ fontWeight: "700" }}>Table {r.table_name}</Text> · {REQUEST_LABEL[r.type]} · {minutesAgo(r.created_at)}
            </Text>
            {r.type === "bill"
              ? <Text style={{ color: colors.muted, fontSize: 12 }}>Counter notified</Text>
              : <Button title="Done" variant="secondary" onPress={() => resolve(r.id)} style={{ minHeight: 38 }} />}
          </View>
        ))}

        {areas.map((area) => (
          <View key={area} style={{ marginTop: 14 }}>
            <Text style={st.area}>{area.toUpperCase()}</Text>
            <View style={st.grid}>
              {floor!.tables.filter((t) => t.area === area).map((t) => (
                <TableTile
                  key={t.id}
                  t={t}
                  onPress={() => onOpen(t.order_id ? { orderId: t.order_id, tableName: t.name } : { tableId: t.id, tableName: t.name })}
                />
              ))}
            </View>
          </View>
        ))}
        {floor && floor.tables.length === 0 && <Text style={[st.muted, { textAlign: "center", marginTop: 40 }]}>No tables set up yet.</Text>}
      </ScrollView>
    </View>
  );
}

function TableTile({ t, onPress }: { t: FloorTable; onPress: () => void }) {
  const theme = useTheme();
  const busy = !!t.order_id;
  const billed = t.order_status === "billed";
  const asked = busy && !billed && !!t.bill_requested;
  const border = billed ? colors.green : asked ? colors.amber : busy ? theme.brand : colors.line;
  const bg = billed ? colors.greenSoft : asked ? colors.amberSoft : busy ? theme.brandSoft : "#fff";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Table ${t.name}`} onPress={onPress} style={({ pressed }) => [st.tile, { borderColor: border, backgroundColor: bg, opacity: pressed ? 0.75 : 1 }]}>
      {busy && (t.ready_items > 0 || t.kitchen_items > 0 || t.served_items > 0) && (
        <View style={[st.badge, { backgroundColor: t.ready_items ? colors.green : t.kitchen_items ? colors.amber : colors.muted }]}>
          <Text style={st.badgeText}>{t.ready_items ? `${t.ready_items} ready` : t.kitchen_items ? `${t.kitchen_items} ${t.cooking_items === t.kitchen_items ? "cooking" : "in kitchen"}` : "Served"}</Text>
        </View>
      )}
      <Text style={[st.tileName, { color: busy ? (billed ? colors.green : theme.brandDark) : colors.ink }]}>{t.name}</Text>
      {busy ? (
        <>
          <Text style={st.tileSub}>{inr(t.total ?? 0)}</Text>
          <Text style={st.tileSub}>{billed ? "Bill printed" : asked ? "Bill requested" : minutesAgo(t.order_started!)}</Text>
        </>
      ) : (
        <Text style={[st.tileSub, { color: colors.muted }]}>{t.seats} seats</Text>
      )}
    </Pressable>
  );
}

const st = StyleSheet.create({
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.line, backgroundColor: "#fff" },
  hello: { fontSize: 18, fontWeight: "700", color: colors.ink },
  muted: { color: colors.muted, fontSize: 13 },
  request: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.amberSoft, borderColor: "#fde68a", borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 8 },
  area: { fontSize: 12, fontWeight: "700", color: colors.muted, letterSpacing: 0.6, marginBottom: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: { width: "31%", aspectRatio: 1, borderRadius: 14, borderWidth: 2, alignItems: "center", justifyContent: "center", padding: 6 },
  tileName: { fontSize: 20, fontWeight: "700" },
  tileSub: { fontSize: 12, color: colors.ink, marginTop: 2 },
  badge: { position: "absolute", top: 6, right: 6, borderRadius: 8, paddingHorizontal: 5, paddingVertical: 1 },
  badgeText: { color: "#fff", fontSize: 10, fontWeight: "700" },
});
