import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { parseCaptureQuery } from "@/lib/ride-capture";

export default function CaptureRedirectScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    amount?: string;
    source?: string;
    sourcePackage?: string;
    manual?: string;
  }>();

  useEffect(() => {
    const capture = parseCaptureQuery(params);
    router.replace({
      pathname: "/(tabs)",
      params: capture
        ? {
            capture_amount: (capture.amountCents / 100).toFixed(2),
            ...(capture.sourcePackage ? { capture_source: capture.sourcePackage } : {}),
            ...(capture.manual ? { capture_manual: "1" } : {}),
          }
        : {},
    });
  }, [params, router]);

  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#22C55E" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#080A09",
    alignItems: "center",
    justifyContent: "center",
  },
});
