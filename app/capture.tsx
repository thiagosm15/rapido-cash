import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

export default function CaptureRedirectScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ amount?: string; sourcePackage?: string }>();

  useEffect(() => {
    router.replace({
      pathname: "/(tabs)",
      params: {
        ...(typeof params.amount === "string" ? { capture_amount: params.amount } : {}),
        ...(typeof params.sourcePackage === "string"
          ? { capture_source: params.sourcePackage }
          : {}),
      },
    });
  }, [params.amount, params.sourcePackage, router]);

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
