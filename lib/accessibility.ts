import { NativeModules, Platform } from "react-native";

type NativeAccessibilityModule = {
  getState: () => Promise<{
    enabled: boolean;
    lastCapture: string | null;
    recentApps: string | null;
    lastSeenAt: number;
    batteryOptimizationIgnored: boolean;
  }>;
  clearDiagnostics: () => Promise<boolean>;
  openSettings: () => void;
  openBatterySettings: () => void;
  openNotificationSettings: () => void;
  startMonitor: () => void;
};

const nativeModule: NativeAccessibilityModule | null =
  Platform.OS === "android" ? (NativeModules.RapidocashAccessibility ?? null) : null;

export const isAccessibilitySupported = nativeModule !== null;

export type AccessibilityCapture = {
  amount: string;
  package: string;
  marker: string;
  time: number;
};

export type AccessibilityState = {
  supported: boolean;
  enabled: boolean;
  batteryOptimizationIgnored: boolean;
  lastCapture: AccessibilityCapture | null;
  recentApps: Array<{ package: string; time: number }>;
};

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const UNAVAILABLE: AccessibilityState = {
  supported: false,
  enabled: false,
  batteryOptimizationIgnored: false,
  lastCapture: null,
  recentApps: [],
};

export async function getAccessibilityState(): Promise<AccessibilityState> {
  if (!nativeModule) return UNAVAILABLE;
  try {
    const state = await nativeModule.getState();
    const recentApps = Object.entries(
      safeJson<Record<string, { time?: number }>>(state.recentApps, {}),
    ).map(([pkg, entry]) => ({ package: pkg, time: Number(entry?.time ?? 0) }));
    return {
      supported: true,
      enabled: Boolean(state.enabled),
      batteryOptimizationIgnored: Boolean(state.batteryOptimizationIgnored),
      lastCapture: safeJson<AccessibilityCapture | null>(state.lastCapture, null),
      recentApps,
    };
  } catch {
    return { ...UNAVAILABLE, supported: true };
  }
}

export function openAccessibilitySettings() {
  if (!nativeModule) return false;
  nativeModule.openSettings();
  return true;
}

export function openBatterySettings() {
  if (!nativeModule) return false;
  nativeModule.openBatterySettings();
  return true;
}

export function openNotificationSettings() {
  if (!nativeModule) return false;
  nativeModule.openNotificationSettings();
  return true;
}

/** Starts the fixed "verificando se a acessibilidade está ativa" notification and monitor. */
export function startAccessibilityMonitor() {
  if (!nativeModule) return;
  try {
    nativeModule.startMonitor();
  } catch {
    // Monitor is optional.
  }
}

export async function clearAccessibilityDiagnostics() {
  if (!nativeModule) return;
  try {
    await nativeModule.clearDiagnostics();
  } catch {
    // Diagnosis is optional.
  }
}
