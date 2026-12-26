import { Redirect } from "expo-router";

export default function NotFoundFallback() {
  return <Redirect href="/(tabs)" />;
}
