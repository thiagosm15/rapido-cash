import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { trpc } from "@/lib/trpc";

WebBrowser.maybeCompleteAuthSession();

export default function MercadoPagoCallbackScreen() {
  const router = useRouter();
  const utils = trpc.useUtils();
  const params = useLocalSearchParams<{ status?: string; reason?: string }>();

  useEffect(() => {
    let active = true;
    const finish = async () => {
      try {
        await Promise.all([
          utils.mercadopago.status.invalidate(),
          utils.driver.dashboard.invalidate(),
        ]);
      } catch {
        // Ignore cache errors while redirecting.
      }
      if (!active) return;
      router.replace({
        pathname: "/(tabs)",
        params: {
          mp_status: typeof params.status === "string" ? params.status : "connected",
          ...(typeof params.reason === "string" && params.reason
            ? { mp_reason: params.reason }
            : {}),
        },
      });
    };
    finish();
    return () => {
      active = false;
    };
  }, [params.reason, params.status, router, utils]);

  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#22C55E" />
      <Text style={styles.title}>Atualizando Mercado Pago…</Text>
      <Text style={styles.subtitle}>Voltando para o Rápido Cash</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#080A09",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  title: { color: "#F4F7F5", fontSize: 18, fontWeight: "800" },
  subtitle: { color: "#8D9D93", fontSize: 13 },
});
