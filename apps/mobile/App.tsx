import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, BackHandler, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { api, onSessionExpired, setToken } from "./src/lib/api";
import { colors } from "./src/lib/config";
import { getSecret, setSecret } from "./src/lib/storage";
import { PRODUCT_THEME, ThemeProvider, themeFor } from "./src/lib/theme";
import type { Staff } from "./src/lib/types";
import { FloorScreen, type OpenTarget } from "./src/screens/FloorScreen";
import { OrderScreen } from "./src/screens/OrderScreen";
import { PinScreen } from "./src/screens/PinScreen";

const TOKEN_KEY = "restro.token";

type Stage =
  | { name: "loading" }
  | { name: "signin" }
  | { name: "floor"; staff: Staff }
  | { name: "order"; staff: Staff; target: OpenTarget };

/** Restro OS waiter app: waiters sign in with their Waiter ID + PIN, then take orders for their outlet. */
export default function App() {
  const [stage, setStage] = useState<Stage>({ name: "loading" });

  const signOut = useCallback(async () => {
    setToken(null);
    await setSecret(TOKEN_KEY, null);
    setStage({ name: "signin" });
  }, []);

  useEffect(() => {
    onSessionExpired(() => { signOut(); });
    (async () => {
      const token = await getSecret(TOKEN_KEY);
      if (!token) return setStage({ name: "signin" });
      setToken(token);
      try {
        const { user } = await api<{ user: Staff }>("/auth/me");
        setStage(user.role === "waiter" ? { name: "floor", staff: user } : { name: "signin" });
      } catch {
        setStage({ name: "signin" });
      }
    })();
  }, [signOut]);

  // Android back button: order → floor.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stage.name === "order") {
        setStage({ name: "floor", staff: stage.staff });
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [stage]);

  const backToFloor = useCallback(() => {
    setStage((s) => (s.name === "order" ? { name: "floor", staff: s.staff } : s));
  }, []);

  let body;
  switch (stage.name) {
    case "loading":
      body = <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.brand} /></View>;
      break;
    case "signin":
      body = (
        <PinScreen
          onSignedIn={async (token, staff) => {
            setToken(token);
            await setSecret(TOKEN_KEY, token);
            setStage({ name: "floor", staff });
          }}
        />
      );
      break;
    case "floor":
      body = (
        <FloorScreen
          staff={stage.staff}
          outletId={stage.staff.outletIds[0]}
          onOpen={(target) => setStage({ name: "order", staff: stage.staff, target })}
          onSignOut={signOut}
        />
      );
      break;
    case "order":
      body = <OrderScreen outletId={stage.staff.outletIds[0]} target={stage.target} onBack={backToFloor} />;
      break;
  }

  // The sign-in screen shows Restro OS; after sign-in, the restaurant's own branding (if its plan includes it).
  const theme = stage.name === "floor" || stage.name === "order" ? themeFor(stage.staff.branding, stage.staff.tenantName) : PRODUCT_THEME;

  return (
    <ThemeProvider theme={theme}>
      <SafeAreaProvider>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <StatusBar style="dark" />
          {body}
        </SafeAreaView>
      </SafeAreaProvider>
    </ThemeProvider>
  );
}
