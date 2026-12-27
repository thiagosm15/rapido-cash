import { NativeModules, Platform } from "react-native";

type NativeAccessibilityModule = {
  getState: () => Promise<{
    enabled: boolean;
    serviceConnected: boolean;
    bubbleShown: boolean;
    lastCapture: string | null;
    lastRideScreen: string | null;
    lastFocus: string | null;
    lastBubble: string | null;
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
  app?: string | null;
  hasAmount?: boolean;
  manual?: boolean;
};

export type AccessibilityRideScreen = {
  package: string;
  app: string | null;
  known: boolean;
  marker: string | null;
  amounts: number[];
  /** Every window package the service saw on the last read (top window first). */
  windows?: string[];
  captured: boolean;
  reason: string;
  sample: string;
  time: number;
};

export type AccessibilityFocus = { package: string; time: number };

/** Last floating button tap, recorded by the Android service. */
export type AccessibilityBubbleCapture = {
  package: string | null;
  app?: string | null;
  amount: string | null;
  marker: string | null;
  hasAmount: boolean;
  reason: string;
  windows?: string[];
  time: number;
};

export type AccessibilityState = {
  supported: boolean;
  enabled: boolean;
  /** The Android accessibility service is running right now. */
  serviceConnected: boolean;
  /** The round floating button is on screen. */
  bubbleShown: boolean;
  batteryOptimizationIgnored: boolean;
  lastCapture: AccessibilityCapture | null;
  lastRideScreen: AccessibilityRideScreen | null;
  lastFocus: AccessibilityFocus | null;
  lastBubble: AccessibilityBubbleCapture | null;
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
  serviceConnected: false,
  bubbleShown: false,
  batteryOptimizationIgnored: false,
  lastCapture: null,
  lastRideScreen: null,
  lastFocus: null,
  lastBubble: null,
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
      serviceConnected: Boolean(state.serviceConnected),
      bubbleShown: Boolean(state.bubbleShown),
      batteryOptimizationIgnored: Boolean(state.batteryOptimizationIgnored),
      lastCapture: safeJson<AccessibilityCapture | null>(state.lastCapture, null),
      lastRideScreen: safeJson<AccessibilityRideScreen | null>(state.lastRideScreen, null),
      lastFocus: safeJson<AccessibilityFocus | null>(state.lastFocus, null),
      lastBubble: safeJson<AccessibilityBubbleCapture | null>(state.lastBubble, null),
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
