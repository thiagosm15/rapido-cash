import QRCode from "qrcode";
import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  ViewStyle,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import * as Application from "expo-application";
import * as IntentLauncher from "expo-intent-launcher";
import * as Notifications from "expo-notifications";
import * as WebBrowser from "expo-web-browser";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Auth from "@/lib/_core/auth";
import {
  getAccessibilityState,
  isAccessibilitySupported,
  openAccessibilitySettings as openNativeAccessibilitySettings,
  openBatterySettings,
  openNotificationSettings,
  startAccessibilityMonitor,
  type AccessibilityState,
} from "@/lib/accessibility";
import { appNameFromPackage, parseCaptureQuery } from "@/lib/ride-capture";
import { startOAuthLogin } from "@/constants/oauth";
import { useAuth } from "@/hooks/use-auth";
import { trpc } from "@/lib/trpc";

WebBrowser.maybeCompleteAuthSession();
const RAPIDO_CASH_LOGO = require("@/assets/images/rapidocash-logo.png");

const MP_CONNECT_FAILED_MESSAGE = "Não foi possível conectar. Tente de novo.";

/** Technical signatures (SQL, API, tokens, URLs, e-mails) must never reach the driver screen. */
const TECHNICAL_ERROR_PATTERN =
  /(sql|select\s|insert\s|update\s|delete\s|duplicate|constraint|column|syntax|fetch failed|network|econn|er_|at row|token|app_usr|bearer|https?:\/\/|\S+@\S+|stack|\bzod\b|\[object)/i;

const safeMessage = (err: unknown, fallback: string) => {
  if (!(err instanceof Error)) return fallback;
  const message = (err.message ?? "").trim();
  if (!message || message.length > 140 || TECHNICAL_ERROR_PATTERN.test(message)) return fallback;
  return message;
};

const mpConnectionErrorText = (reason: string | null | undefined) =>
  reason === "canceled" ? "Autorização cancelada. Tente de novo quando quiser." : MP_CONNECT_FAILED_MESSAGE;

/** Installed app version and build number (the build number changes with every EAS build). */
const installedVersionLine = () =>
  `${Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? "—"} (build ${
    Application.nativeBuildVersion ?? Constants.expoConfig?.android?.versionCode ?? "—"
  })`;

/** Plain-language reason shown in the reading diagnostics (values come from the Android service). */
const rideReasonText = (reason: string | null | undefined): string => {
  switch (reason) {
    case "capturado":
      return "valor capturado, Pix aberto sozinho.";
    case "botão flutuante":
      return "valor lido pelo botão flutuante.";
    case "botão flutuante sem marcador":
      return "botão flutuante: valor lido, mas a tela não mostra o marcador final.";
    case "lendo":
      return "valor na tela, confirmando antes de abrir.";
    case "repetido":
      return "mesma corrida já cobrada nos últimos 60 segundos.";
    case "aguardando":
      return "aguardando alguns segundos após a última cobrança.";
    case "sem marcador final":
      return "tela sem marcador de corrida finalizada, por isso não abre sozinho.";
    case "corrida em andamento":
      return "corrida ainda em andamento, por isso não abre.";
    case "sem valor":
      return "marcador encontrado, mas nenhum valor legível.";
    case "tela sem texto":
      return "a tela do aplicativo não expõe texto para leitura.";
    case "pacote não cadastrado":
      return "pacote não reconhecido: o aplicativo em uso ainda não está na lista.";
    case "nenhuma janela lida":
      return "nenhuma janela do aplicativo de motorista foi encontrada (janela errada).";
    default:
      return "ainda sem leitura desta tela.";
  }
};

type IconName = keyof typeof Ionicons.glyphMap;
type ScreenName =
  | "home"
  | "receive"
  | "pix"
  | "cash"
  | "receipt"
  | "goal"
  | "split"
  | "history"
  | "settings"
  | "accessibility";

type ActiveRide = {
  amountCents: number;
  appName: string | null;
  sourcePackage: string | null;
  splitPart: number | null;
  splitGroupId: string | null;
};

type ReceiptData = {
  id: string;
  amountCents: number;
  method: "pix" | "cash";
  paidAt: string;
  appName: string | null;
  mpOrderId: string | null;
};

const COLORS = {
  ink: "#080A09",
  panel: "#111614",
  panelElevated: "#171D1A",
  border: "#253029",
  text: "#F4F7F5",
  muted: "#8D9D93",
  green: "#22C55E",
  greenSoft: "#12311F",
  greenLine: "#2B6F43",
  yellow: "#F4C84A",
  blue: "#4D9EFF",
  orange: "#F38B3D",
  purple: "#A875F5",
  cyan: "#6ED7E8",
  red: "#F56B6B",
};

const appCatalog = [
  { name: "99", color: COLORS.yellow },
  { name: "RapidoCar", color: COLORS.blue },
  { name: "LOG Urbano", color: COLORS.orange },
  { name: "MooveCar", color: COLORS.purple },
  { name: "Urbano Norte", color: COLORS.green },
  { name: "Te Levo", color: COLORS.cyan },
  { name: "Particular", color: COLORS.red },
] as const;

const defaultWorkApps: Record<string, boolean> = Object.fromEntries(
  appCatalog.map((app) => [app.name, false]),
);

const moneyFromCents = (cents: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);

const parseMoneyToCents = (value: string) => {
  const normalized = value.replace(/[^0-9,.]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.round(parsed * 100);
};

const useAccessibilityStatus = (active: boolean) => {
  const [state, setState] = useState<AccessibilityState | null>(null);
  const refresh = useCallback(async () => {
    const next = await getAccessibilityState();
    setState(next);
    // The fixed notification and the foreground service exist only while reading is on.
    if (Platform.OS === "android" && next.enabled) startAccessibilityMonitor();
  }, []);

  useEffect(() => {
    if (!active) return;
    const initial = setTimeout(refresh, 0);
    const poll = setInterval(refresh, 10_000);
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    return () => {
      clearTimeout(initial);
      clearInterval(poll);
      sub.remove();
    };
  }, [active, refresh]);

  return { accessibilityState: state, refreshAccessibility: refresh };
};

const formatReceiptDate = (isoDate: string) =>
  new Date(isoDate).toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" });

const Toggle = ({ value, onPress }: { value: boolean; onPress: () => void }) => (
  <Pressable
    accessibilityRole="switch"
    accessibilityState={{ checked: value }}
    onPress={onPress}
    style={[styles.toggle, value && styles.toggleOn]}
  >
    <View style={[styles.toggleThumb, value && styles.toggleThumbOn]} />
  </Pressable>
);

const Icon = ({
  name,
  size = 20,
  color = COLORS.text,
}: {
  name: IconName;
  size?: number;
  color?: string;
}) => <Ionicons color={color} name={name} size={size} />;

const Brand = () => (
  <View style={styles.brandRow}>
    <Image source={require("../../assets/images/rapidocash-logo.png")} style={styles.brandMark} />
    <View>
      <Text style={styles.brandName}>Rápido Cash</Text>
      <Text style={styles.brandCaption}>caixa de bordo</Text>
    </View>
  </View>
);

const Header = ({
  title,
  subtitle,
  onBack,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
}) => (
  <View style={styles.header}>
    <View style={styles.headerTitleRow}>
      {onBack ? (
        <Pressable accessibilityLabel="Voltar" onPress={onBack} style={styles.backButton}>
          <Icon name="arrow-back" size={21} />
        </Pressable>
      ) : null}
      <View style={{ flexShrink: 1 }}>
        <Text style={styles.screenTitle}>{title}</Text>
        {subtitle ? <Text style={styles.screenSubtitle}>{subtitle}</Text> : null}
      </View>
    </View>
    {!onBack ? <View style={styles.statusDot} /> : null}
  </View>
);

const Button = ({
  label,
  onPress,
  icon,
  variant = "primary",
  style,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
}) => (
  <Pressable
    accessibilityRole="button"
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [
      styles.button,
      variant === "secondary" && styles.buttonSecondary,
      variant === "ghost" && styles.buttonGhost,
      variant === "danger" && styles.buttonDanger,
      disabled && styles.buttonDisabled,
      pressed && !disabled && styles.pressed,
      style,
    ]}
  >
    {icon ? (
      <Icon
        name={icon}
        size={19}
        color={
          variant === "primary"
            ? COLORS.ink
            : variant === "danger"
              ? COLORS.red
              : COLORS.text
        }
      />
    ) : null}
    <Text
      style={[
        styles.buttonText,
        variant !== "primary" && styles.buttonTextSecondary,
        variant === "danger" && { color: COLORS.red },
        disabled && styles.buttonTextDisabled,
      ]}
    >
      {label}
    </Text>
  </Pressable>
);

const Card = ({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) => (
  <View style={[styles.card, style]}>{children}</View>
);

const Chip = ({
  label,
  color = COLORS.green,
  dark = false,
}: {
  label: string;
  color?: string;
  dark?: boolean;
}) => (
  <View style={[styles.chip, { backgroundColor: dark ? COLORS.panelElevated : `${color}1E` }]}>
    <View style={[styles.chipDot, { backgroundColor: dark ? COLORS.muted : color }]} />
    <Text style={[styles.chipText, { color: dark ? COLORS.muted : color }]}>{label}</Text>
  </View>
);

const QRCodeView = ({ value }: { value: string }) => {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
      const size = qr.modules.size;
      return Array.from({ length: size }, (_, row) =>
        Array.from({ length: size }, (_, col) => Boolean(qr.modules.data[row * size + col])),
      );
    } catch {
      return [];
    }
  }, [value]);

  if (!matrix.length) return null;

  const cellSize = matrix.length > 45 ? 3 : 4;

  return (
    <View style={styles.qrFrame}>
      <View style={styles.qrGrid}>
        {matrix.map((row, rowIndex) => (
          <View key={`row-${rowIndex}`} style={{ flexDirection: "row", height: cellSize }}>
            {row.map((filled, colIndex) => (
              <View
                key={`cell-${rowIndex}-${colIndex}`}
                style={{
                  width: cellSize,
                  height: cellSize,
                  backgroundColor: filled ? "#0A0D0B" : "#FFFFFF",
                }}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
};

const Metric = ({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) => (
  <View style={styles.metric}>
    <Text style={styles.metricLabel}>{label}</Text>
    <Text style={[styles.metricValue, accent && styles.metricValueAccent]}>{value}</Text>
  </View>
);

const BottomNav = ({
  screen,
  onChange,
}: {
  screen: ScreenName;
  onChange: (screen: ScreenName) => void;
}) => {
  const items: { key: ScreenName; label: string; icon: IconName }[] = [
    { key: "home", label: "Início", icon: "home-outline" },
    { key: "history", label: "Histórico", icon: "time-outline" },
    { key: "goal", label: "Meta", icon: "flag-outline" },
    { key: "settings", label: "Ajustes", icon: "settings-outline" },
  ];
  return (
    <View style={styles.bottomNav}>
      {items.map((item) => {
        const active = screen === item.key;
        return (
          <Pressable key={item.key} onPress={() => onChange(item.key)} style={styles.navItem}>
            <Icon name={item.icon} size={21} color={active ? COLORS.green : COLORS.muted} />
            <Text style={[styles.navLabel, active && styles.navLabelActive]}>{item.label}</Text>
            {active ? <View style={styles.navIndicator} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
};

const HomeDashboard = ({
  go,
  driverFirstName,
  totalCents,
  ridesCount,
  averageTicketCents,
  dailyGoalCents,
  lastPaidCharge,
  activeRide,
  mpConnected,
  latestBroadcast,
  accessibilityOff,
  accessibilityState,
  onEnableAccessibility,
  captureNotice,
}: {
  go: (screen: ScreenName) => void;
  driverFirstName: string | null;
  totalCents: number;
  ridesCount: number;
  averageTicketCents: number;
  dailyGoalCents: number | null;
  lastPaidCharge: {
    id: string;
    amountCents: number;
    method: "pix" | "cash";
    appName: string | null;
    paidAt: string | null;
  } | null;
  activeRide: ActiveRide | null;
  mpConnected: boolean;
  latestBroadcast: { id: number; title: string; body: string; createdAt: string } | null;
  accessibilityOff: boolean;
  accessibilityState: AccessibilityState | null;
  onEnableAccessibility: () => void;
  captureNotice: string | null;
}) => {
  const goalPercent =
    dailyGoalCents && dailyGoalCents > 0
      ? Math.min(100, Math.round((totalCents / dailyGoalCents) * 100))
      : null;

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <View style={styles.topBar}>
        <Brand />
        <Pressable
          accessibilityLabel="Ajustes da conta"
          onPress={() => go("settings")}
          style={styles.circleButton}
        >
          <Icon
            name={mpConnected ? "checkmark-circle-outline" : "link-outline"}
            size={20}
            color={mpConnected ? COLORS.green : COLORS.muted}
          />
        </Pressable>
      </View>

      <View style={styles.greetingBlock}>
        <Text style={styles.eyebrow}>CAIXA DO RÁPIDO CASH</Text>
        <Text style={styles.greeting}>
          {driverFirstName ? `Olá, ${driverFirstName}.` : "Olá."}
        </Text>
        <Text style={styles.helper}>
          {activeRide
            ? "Uma corrida finalizada está pronta para cobrança."
            : "Finalize uma corrida para começar uma cobrança."}
        </Text>
      </View>

      {accessibilityOff ? (
        <Card style={[styles.secureNote, styles.accessibilityWarning]}>
          <Icon name="warning-outline" size={20} color={COLORS.yellow} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={styles.accessibilityWarningTitle}>Leitura automática desligada</Text>
            <Text style={styles.accessibilityWarningText}>
              Sem ela, o Pix não abre sozinho quando a corrida termina.
            </Text>
            {accessibilityState && !accessibilityState.batteryOptimizationIgnored ? (
              <Pressable accessibilityRole="button" onPress={() => openBatterySettings()}>
                <Text style={styles.accessibilityWarningLink}>
                  Permitir uso em segundo plano para o Android não desligar sozinho
                </Text>
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={onEnableAccessibility}
            style={styles.accessibilityWarningButton}
          >
            <Text style={styles.accessibilityWarningButtonText}>Religar</Text>
          </Pressable>
        </Card>
      ) : null}

      {captureNotice ? (
        <Card style={[styles.secureNote, styles.accessibilityWarning]}>
          <Icon name="information-circle-outline" size={20} color={COLORS.yellow} />
          <Text style={styles.accessibilityWarningText}>{captureNotice}</Text>
        </Card>
      ) : null}

      {latestBroadcast ? (
        <Card style={[styles.secureNote, { borderColor: COLORS.greenLine, backgroundColor: COLORS.greenSoft }]}>
          <Icon name="notifications-outline" size={18} color={COLORS.green} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: COLORS.text, fontSize: 12, fontWeight: "800" }}>
              {latestBroadcast.title}
            </Text>
            <Text style={{ color: "#B8DEC2", fontSize: 11, lineHeight: 16 }}>
              {latestBroadcast.body}
            </Text>
          </View>
        </Card>
      ) : null}

      <Card style={styles.balanceCard}>
        <View style={styles.balanceTop}>
          <Text style={styles.cardKicker}>SALDO DE HOJE</Text>
          {totalCents > 0 ? (
            <Chip label="Recebido" color={COLORS.green} />
          ) : (
            <Chip label="Sem recebimentos" dark />
          )}
        </View>
        <Text style={styles.balanceValue}>{moneyFromCents(totalCents)}</Text>
        <View style={styles.balanceTrend}>
          <Icon
            name={totalCents > 0 ? "checkmark-circle-outline" : "time-outline"}
            size={16}
            color={totalCents > 0 ? COLORS.green : COLORS.muted}
          />
          <Text style={[styles.balanceTrendText, totalCents === 0 && { color: COLORS.muted }]}>
            {totalCents > 0
              ? "Soma de cobranças reais confirmadas hoje"
              : "Nenhuma cobrança recebida hoje"}
          </Text>
        </View>
        <View style={styles.metricsRow}>
          <Metric label="Corridas" value={String(ridesCount)} />
          <Metric label="Ticket médio" value={moneyFromCents(averageTicketCents)} />
        </View>
      </Card>

      {activeRide ? (
        <>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Corrida finalizada</Text>
            <Chip label="Pronta para cobrar" color={COLORS.green} />
          </View>
          <Card style={styles.lastRideCard}>
            <View style={styles.rideTop}>
              <View style={styles.rideApp}>
                <View style={[styles.appDot, { backgroundColor: COLORS.green }]} />
                <Text style={styles.rideAppName}>
                  {activeRide.appName ?? "Valor capturado"}
                </Text>
              </View>
              <Text style={styles.rideTime}>agora</Text>
            </View>
            <View style={styles.rideMain}>
              <View>
                <Text style={styles.rideLabel}>Aguardando pagamento</Text>
                <Text style={styles.rideRoute}>Lida automaticamente para cobrança</Text>
              </View>
              <Text style={styles.rideAmount}>{moneyFromCents(activeRide.amountCents)}</Text>
            </View>
            <View style={styles.rideDivider} />
            <Button label="Receber agora" icon="arrow-forward" onPress={() => go("receive")} />
          </Card>
        </>
      ) : null}

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Última corrida</Text>
        <Pressable onPress={() => go("history")}>
          <Text style={styles.sectionAction}>Ver histórico</Text>
        </Pressable>
      </View>

      {lastPaidCharge ? (
        <Card style={styles.lastRideCard}>
          <View style={styles.rideTop}>
            <View style={styles.rideApp}>
              <View style={[styles.appDot, { backgroundColor: COLORS.green }]} />
              <Text style={styles.rideAppName}>
                {lastPaidCharge.appName ?? "Sem aplicativo identificado"}
              </Text>
            </View>
            <Text style={styles.rideTime}>
              {lastPaidCharge.paidAt
                ? new Date(lastPaidCharge.paidAt).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : ""}
            </Text>
          </View>
          <View style={styles.rideMain}>
            <View>
              <Text style={styles.rideLabel}>Cobrança confirmada</Text>
              <Text style={styles.rideRoute}>
                {lastPaidCharge.method === "pix" ? "Pix" : "Dinheiro"} • registrada no Rápido Cash
              </Text>
            </View>
            <Text style={styles.rideAmount}>{moneyFromCents(lastPaidCharge.amountCents)}</Text>
          </View>
        </Card>
      ) : (
        <Card style={styles.emptyCard}>
          <Icon name="receipt-outline" size={23} color={COLORS.muted} />
          <Text style={styles.emptyTitle}>Nenhuma cobrança recebida</Text>
          <Text style={styles.emptySubtitle}>
            As corridas pagas pelo Rápido Cash aparecerão aqui.
          </Text>
        </Card>
      )}

      <View style={styles.quickGrid}>
        <Pressable onPress={() => go("goal")} style={styles.quickCard}>
          <View style={styles.quickIcon}>
            <Icon name="flag-outline" size={19} color={COLORS.green} />
          </View>
          <Text style={styles.quickTitle}>Meta do dia</Text>
          <Text style={styles.quickSubtitle}>
            {goalPercent !== null ? `${goalPercent}% concluída` : "Sem meta definida"}
          </Text>
          <Icon name="chevron-forward" size={18} color={COLORS.muted} />
        </Pressable>
        <Pressable
          onPress={() => go("split")}
          style={[styles.quickCard, !activeRide && { opacity: 0.6 }]}
        >
          <View style={[styles.quickIcon, { backgroundColor: "#1B2029" }]}>
            <Icon name="people-outline" size={19} color={COLORS.blue} />
          </View>
          <Text style={styles.quickTitle}>Dividir cobrança</Text>
          <Text style={styles.quickSubtitle}>Dois passageiros</Text>
          <Icon name="chevron-forward" size={18} color={COLORS.muted} />
        </Pressable>
      </View>
    </ScrollView>
  );
};

const ReceiveScreen = ({
  go,
  activeRide,
  mpConnected,
  pixFeeCents,
}: {
  go: (screen: ScreenName) => void;
  activeRide: ActiveRide | null;
  mpConnected: boolean;
  pixFeeCents: number;
}) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header
      title="Receber corrida"
      subtitle="Escolha como o passageiro vai pagar"
      onBack={() => go("home")}
    />
    <Card style={styles.amountCard}>
      <Text style={styles.cardKicker}>VALOR A RECEBER</Text>
      <Text style={styles.amountHuge}>{moneyFromCents(activeRide?.amountCents ?? 0)}</Text>
      {pixFeeCents > 0 ? (
        <View style={styles.feeNoticePill}>
          <Text style={styles.feeNoticeText}>
            No Pix: corrida + taxa de {moneyFromCents(pixFeeCents)} ={" "}
            {moneyFromCents((activeRide?.amountCents ?? 0) + pixFeeCents)} para o passageiro
          </Text>
        </View>
      ) : null}
      <View style={styles.amountMeta}>
        <View style={styles.liveDot} />
        <Text style={styles.amountMetaText}>
          {activeRide
            ? `${activeRide.appName ?? "Corrida capturada"} • agora`
            : "Aguardando corrida finalizada"}
        </Text>
      </View>
    </Card>
    <Text style={styles.sectionTitle}>Forma de pagamento</Text>
    <View style={styles.paymentStack}>
      <Pressable
        disabled={!activeRide || activeRide.amountCents <= 0}
        onPress={() => go("pix")}
        style={({ pressed }) => [
          styles.paymentOption,
          (!activeRide || activeRide.amountCents <= 0) && styles.paymentDisabled,
          pressed && styles.pressed,
        ]}
      >
        <View style={[styles.paymentIcon, styles.paymentIconGreen]}>
          <Icon name="qr-code-outline" size={23} color={COLORS.green} />
        </View>
        <View style={styles.paymentCopy}>
          <Text style={styles.paymentTitle}>Pix com QR Code</Text>
          <Text style={styles.paymentSubtitle}>
            {mpConnected
              ? pixFeeCents > 0
                ? `Passageiro paga + ${moneyFromCents(pixFeeCents)} de taxa`
                : "QR Code dinâmico via Mercado Pago"
              : "Conecte o Mercado Pago nos Ajustes"}
          </Text>
        </View>
        <Icon name="chevron-forward" size={20} color={COLORS.muted} />
      </Pressable>

      <View style={[styles.paymentOption, styles.paymentDisabled]}>
        <View style={[styles.paymentIcon, { backgroundColor: "#23251E" }]}>
          <Icon name="card-outline" size={23} color="#777D70" />
        </View>
        <View style={styles.paymentCopy}>
          <Text style={styles.paymentTitleDisabled}>Cartão por aproximação</Text>
          <Text style={styles.paymentSubtitleDisabled}>Disponível em breve</Text>
          <View style={styles.comingSoon}>
            <Text style={styles.comingSoonText}>EM BREVE</Text>
          </View>
        </View>
        <Icon name="lock-closed-outline" size={18} color="#6B736C" />
      </View>

      <Pressable
        disabled={!activeRide || activeRide.amountCents <= 0}
        onPress={() => go("cash")}
        style={({ pressed }) => [
          styles.paymentOption,
          (!activeRide || activeRide.amountCents <= 0) && styles.paymentDisabled,
          pressed && styles.pressed,
        ]}
      >
        <View style={[styles.paymentIcon, { backgroundColor: "#202A22" }]}>
          <Icon name="cash-outline" size={23} color={COLORS.green} />
        </View>
        <View style={styles.paymentCopy}>
          <Text style={styles.paymentTitle}>Dinheiro</Text>
          <Text style={styles.paymentSubtitle}>Calcule o troco automaticamente</Text>
        </View>
        <Icon name="chevron-forward" size={20} color={COLORS.muted} />
      </Pressable>
    </View>
    <Card style={styles.secureNote}>
      <Icon name="shield-checkmark-outline" size={18} color={COLORS.green} />
      <Text style={styles.secureText}>
        O valor só entra no saldo de hoje após confirmação real do pagamento.
      </Text>
    </Card>
  </ScrollView>
);

const PixScreen = ({
  go,
  activeRide,
  isAuthenticated,
  mpConnected,
  pixFeeCents,
  onConfirmed,
}: {
  go: (screen: ScreenName) => void;
  activeRide: ActiveRide | null;
  isAuthenticated: boolean;
  mpConnected: boolean;
  pixFeeCents: number;
  onConfirmed: (receipt: ReceiptData) => void;
}) => {
  const [chargeId, setChargeId] = useState<string | null>(null);
  const [qrData, setQrData] = useState<string | null>(null);
  const [mpOrderId, setMpOrderId] = useState<string | null>(null);
  const [chargeFeeCents, setChargeFeeCents] = useState<number>(pixFeeCents);
  const [chargeTotalCents, setChargeTotalCents] = useState<number>(
    (activeRide?.amountCents ?? 0) + pixFeeCents,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedLabel, setCopiedLabel] = useState(false);
  const [checkingNow, setCheckingNow] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const createdForKeyRef = useRef<string | null>(null);

  const createPixMutation = trpc.mercadopago.createPixCharge.useMutation();
  const cancelPixMutation = trpc.mercadopago.cancelCharge.useMutation();
  const utils = trpc.useUtils();

  const amountCents = activeRide?.amountCents ?? 0;
  const manualCents = parseMoneyToCents(manualInput);
  const chargeRideCents = Math.max(chargeTotalCents - chargeFeeCents, amountCents);

  const generateOrder = useCallback(async (rideCents?: number) => {
    const cents = rideCents ?? activeRide?.amountCents ?? 0;
    if (cents <= 0 || !isAuthenticated || !mpConnected) return;
    setErrorMsg(null);
    setChargeId(null);
    setQrData(null);
    setChargeTotalCents(cents + pixFeeCents);
    try {
      const created = await createPixMutation.mutateAsync({
        amountCents: cents,
        appName: activeRide?.appName ?? null,
        sourcePackage: activeRide?.sourcePackage ?? null,
        splitPart: activeRide?.splitPart ?? null,
        splitGroupId: activeRide?.splitGroupId ?? null,
      });
      setChargeId(created.id);
      setQrData(created.qrData);
      setMpOrderId(created.mpOrderId);
      setChargeFeeCents(created.feeCents);
      setChargeTotalCents(created.totalAmountCents);
    } catch (err) {
      setErrorMsg(safeMessage(err, "Não foi possível gerar o Pix agora. Tente de novo."));
    }
  }, [activeRide, createPixMutation, isAuthenticated, mpConnected, pixFeeCents]);

  useEffect(() => {
    const key = activeRide
      ? `${activeRide.amountCents}-${activeRide.splitPart ?? 0}-${activeRide.splitGroupId ?? "full"}`
      : null;
    if (!key || !isAuthenticated || !mpConnected) return;
    if (createdForKeyRef.current === key) return;
    createdForKeyRef.current = key;
    generateOrder();
  }, [activeRide, generateOrder, isAuthenticated, mpConnected]);

  const statusQuery = trpc.mercadopago.getChargeStatus.useQuery(
    { chargeId: chargeId ?? "" },
    {
      enabled: Boolean(chargeId),
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status === "pending" || !status ? 3000 : false;
      },
    },
  );

  const currentStatus = statusQuery.data?.status ?? "pending";

  useEffect(() => {
    if (statusQuery.data?.status === "paid") {
      onConfirmed({
        id: statusQuery.data.id,
        amountCents: statusQuery.data.amountCents,
        method: "pix",
        paidAt: statusQuery.data.paidAt ?? new Date().toISOString(),
        appName: statusQuery.data.appName,
        mpOrderId: statusQuery.data.mpOrderId,
      });
    }
  }, [onConfirmed, statusQuery.data]);

  const handleCopyCode = async () => {
    if (!qrData) return;
    if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(qrData);
      setCopiedLabel(true);
      setTimeout(() => setCopiedLabel(false), 2000);
      return;
    }
    await Share.share({ message: qrData, title: "Código Pix — Rápido Cash" });
  };

  const handleCheckNow = async () => {
    if (!chargeId) return;
    setCheckingNow(true);
    try {
      const refreshed = await utils.mercadopago.getChargeStatus.fetch({
        chargeId,
        forceRefresh: true,
      });
      if (refreshed.status === "paid") {
        onConfirmed({
          id: refreshed.id,
          amountCents: refreshed.amountCents,
          method: "pix",
          paidAt: refreshed.paidAt ?? new Date().toISOString(),
          appName: refreshed.appName,
          mpOrderId: refreshed.mpOrderId,
        });
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Falha ao consultar o status no Mercado Pago.",
      );
    } finally {
      setCheckingNow(false);
    }
  };

  const handleCancelAndBack = async () => {
    if (chargeId && currentStatus === "pending") {
      try {
        await cancelPixMutation.mutateAsync({ chargeId });
      } catch {
        // Ignore cancellation failures when leaving screen.
      }
    }
    go("receive");
  };

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header
        title="Pix com QR Code"
        subtitle={
          activeRide?.splitPart
            ? `Passageiro ${activeRide.splitPart} de 2`
            : "Mostre para o passageiro escanear"
        }
        onBack={handleCancelAndBack}
      />

      {!isAuthenticated ? (
        <Card style={styles.emptyCard}>
          <Icon name="person-circle-outline" size={28} color={COLORS.yellow} />
          <Text style={styles.emptyTitle}>Entre na sua conta primeiro</Text>
          <Text style={styles.emptySubtitle}>
            Faça login nos Ajustes e autorize sua conta do Mercado Pago para gerar QR Code Pix em
            produção.
          </Text>
          <Button label="Entrar ou cadastrar nos Ajustes" icon="log-in-outline" onPress={() => go("settings")} />
        </Card>
      ) : !mpConnected ? (
        <Card style={styles.emptyCard}>
          <Icon name="link-outline" size={28} color={COLORS.yellow} />
          <Text style={styles.emptyTitle}>Mercado Pago não conectado</Text>
          <Text style={styles.emptySubtitle}>
            Conecte sua conta do Mercado Pago nos Ajustes para gerar QR Code dinâmico no valor de{" "}
            {moneyFromCents(amountCents)} corrida.
          </Text>
          <Button label="Conectar nos Ajustes" icon="settings-outline" onPress={() => go("settings")} />
        </Card>
      ) : createPixMutation.isPending ? (
        <Card style={styles.emptyCard}>
          <ActivityIndicator size="large" color={COLORS.green} />
          <Text style={styles.emptyTitle}>Gerando QR Code dinâmico…</Text>
          <Text style={styles.emptySubtitle}>
            Criando pedido de {moneyFromCents(chargeTotalCents)} na sua conta do Mercado Pago.
          </Text>
        </Card>
      ) : errorMsg ? (
        <Card style={styles.emptyCard}>
          <Icon name="alert-circle-outline" size={28} color={COLORS.red} />
          <Text style={styles.emptyTitle}>Erro ao gerar cobrança</Text>
          <Text style={styles.emptySubtitle}>{errorMsg}</Text>
          <Button
            label="Tentar novamente"
            icon="refresh-outline"
            onPress={() => {
              createdForKeyRef.current = null;
              generateOrder(amountCents > 0 ? amountCents : manualCents);
            }}
          />
          <Button label="Abrir Ajustes" variant="secondary" onPress={() => go("settings")} />
        </Card>
      ) : qrData ? (
        <>
          <View style={styles.pixStatus}>
            <View
              style={[
                styles.liveDot,
                currentStatus !== "pending" && { backgroundColor: COLORS.yellow },
              ]}
            />
            <Text style={styles.pixStatusText}>
              {currentStatus === "pending"
                ? "Aguardando confirmação automática do servidor…"
                : currentStatus === "expired"
                  ? "QR Code expirado"
                  : "Cobrança cancelada"}
            </Text>
          </View>

          <Card style={styles.qrCard}>
            <QRCodeView value={qrData} />
            <Text style={styles.pixAmount}>{moneyFromCents(chargeTotalCents)}</Text>
            {chargeFeeCents > 0 ? (
              <View style={styles.feeNoticePill}>
                <Text style={styles.feeNoticeText}>
                  Corrida {moneyFromCents(chargeRideCents)} + Taxa de serviço{" "}
                  {moneyFromCents(chargeFeeCents)}
                </Text>
              </View>
            ) : null}
            <Text style={styles.pixMerchant}>Rápido Cash • Mercado Pago</Text>
            <Text style={styles.pixHint}>
              Assim que o passageiro pagar, o servidor confirma e abre o recibo sozinho.
            </Text>
            {mpOrderId ? <Text style={styles.orderIdText}>Pedido {mpOrderId}</Text> : null}
          </Card>

          <View style={styles.pixCodeRow}>
            <Text style={styles.pixCodeLabel}>Código Pix Copia e Cola</Text>
            <Pressable onPress={handleCopyCode} style={styles.copyButton}>
              <Icon name="copy-outline" size={15} color={COLORS.green} />
              <Text style={styles.copyText}>
                {copiedLabel ? "Copiado" : Platform.OS === "web" ? "Copiar" : "Compartilhar"}
              </Text>
            </Pressable>
          </View>
          <Text numberOfLines={2} style={styles.pixPayload}>
            {qrData}
          </Text>

          {currentStatus === "pending" ? (
            <Button
              label={checkingNow ? "Verificando no Mercado Pago…" : "Verificar pagamento agora"}
              icon="refresh-outline"
              variant="secondary"
              disabled={checkingNow}
              onPress={handleCheckNow}
            />
          ) : (
            <Button
              label="Gerar novo QR Code"
              icon="qr-code-outline"
              onPress={() => {
                createdForKeyRef.current = null;
                generateOrder(amountCents > 0 ? amountCents : manualCents);
              }}
            />
          )}

          <Button
            label="Cancelar e escolher outra forma"
            variant="ghost"
            onPress={handleCancelAndBack}
          />
        </>
      ) : (
        <>
          <Card style={styles.emptyCard}>
            <Icon name="create-outline" size={28} color={COLORS.green} />
            <Text style={styles.emptyTitle}>Digite o valor da corrida</Text>
            <Text style={styles.emptySubtitle}>
              O Rápido Cash não conseguiu ler o valor na tela. Digite o valor da corrida para gerar o
              Pix com a taxa de serviço somada.
            </Text>
          </Card>
          <Text style={styles.fieldLabel}>Valor da corrida</Text>
          <View style={styles.inputShell}>
            <Text style={styles.inputPrefix}>R$</Text>
            <TextInput
              accessibilityLabel="Valor da corrida"
              keyboardType="decimal-pad"
              value={manualInput}
              onChangeText={setManualInput}
              style={styles.moneyInput}
              placeholder="0,00"
              placeholderTextColor={COLORS.muted}
              autoFocus
            />
          </View>
          {manualCents > 0 ? (
            <Text style={styles.centerHint}>
              Passageiro paga {moneyFromCents(manualCents + pixFeeCents)} (corrida + taxa{" "}
              {moneyFromCents(pixFeeCents)}).
            </Text>
          ) : null}
          <Button
            label="Gerar QR Code Pix"
            icon="qr-code-outline"
            disabled={manualCents <= 0}
            onPress={() => generateOrder(manualCents)}
          />
          <Button label="Voltar ao início" variant="secondary" onPress={() => go("home")} />
        </>
      )}
    </ScrollView>
  );
};

const CashScreen = ({
  go,
  activeRide,
  isAuthenticated,
  onConfirmed,
}: {
  go: (screen: ScreenName) => void;
  activeRide: ActiveRide | null;
  isAuthenticated: boolean;
  onConfirmed: (receipt: ReceiptData) => void;
}) => {
  const [given, setGiven] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const recordCashMutation = trpc.driver.recordCashCharge.useMutation();

  const amountCents = activeRide?.amountCents ?? 0;
  const givenCents = parseMoneyToCents(given);
  const changeCents = Math.max(0, givenCents - amountCents);

  const handleConfirm = async () => {
    if (!activeRide || amountCents <= 0 || givenCents < amountCents) return;
    if (!isAuthenticated) {
      setErrorMsg("Entre na sua conta nos Ajustes para salvar o recebimento no histórico.");
      return;
    }
    setErrorMsg(null);
    try {
      const saved = await recordCashMutation.mutateAsync({
        amountCents,
        appName: activeRide.appName,
        sourcePackage: activeRide.sourcePackage,
      });
      onConfirmed({
        id: saved.id,
        amountCents: saved.amountCents,
        method: "cash",
        paidAt: saved.paidAt ?? new Date().toISOString(),
        appName: saved.appName,
        mpOrderId: null,
      });
    } catch (err) {
      setErrorMsg(safeMessage(err, "Não foi possível registrar o pagamento em dinheiro."));
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header
        title="Dinheiro"
        subtitle="Calcule o troco antes de concluir"
        onBack={() => go("receive")}
      />
      <Card style={styles.cashRideCard}>
        <View>
          <Text style={styles.cardKicker}>VALOR DA CORRIDA</Text>
          <Text style={styles.cashRideAmount}>{moneyFromCents(amountCents)}</Text>
        </View>
        <Chip label="Dinheiro" color={COLORS.green} />
      </Card>
      <Text style={styles.fieldLabel}>Valor dado pelo passageiro</Text>
      <View style={styles.inputShell}>
        <Text style={styles.inputPrefix}>R$</Text>
        <TextInput
          accessibilityLabel="Valor dado pelo passageiro"
          keyboardType="decimal-pad"
          value={given}
          onChangeText={setGiven}
          style={styles.moneyInput}
          placeholder="0,00"
          placeholderTextColor={COLORS.muted}
        />
      </View>
      <View style={styles.quickCashRow}>
        {["20,00", "50,00", "100,00"].map((value) => (
          <Pressable
            key={value}
            onPress={() => setGiven(value)}
            style={[styles.cashChip, given === value && styles.cashChipActive]}
          >
            <Text style={[styles.cashChipText, given === value && styles.cashChipTextActive]}>
              R$ {value}
            </Text>
          </Pressable>
        ))}
      </View>
      <Card style={styles.changeCard}>
        <Text style={styles.cardKicker}>TROCO PARA DEVOLVER</Text>
        <Text style={styles.changeValue}>{moneyFromCents(changeCents)}</Text>
        <View style={styles.changeMeta}>
          <Text style={styles.changeMetaText}>Recebido {moneyFromCents(givenCents)}</Text>
          <Text style={styles.changeMetaText}>Corrida {moneyFromCents(amountCents)}</Text>
        </View>
      </Card>
      {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}
      <Button
        label={recordCashMutation.isPending ? "Registrando…" : "Confirmar dinheiro"}
        icon="checkmark"
        onPress={handleConfirm}
        disabled={recordCashMutation.isPending || amountCents <= 0 || givenCents < amountCents}
      />
      <Text style={styles.centerHint}>Confira o valor antes de entregar o troco.</Text>
    </ScrollView>
  );
};

const ReceiptScreen = ({
  go,
  receipt,
  driverName,
}: {
  go: (screen: ScreenName) => void;
  receipt: ReceiptData | null;
  driverName: string;
}) => {
  const handleSendWhatsApp = async () => {
    if (!receipt) return;
    const methodLabel = receipt.method === "pix" ? "Pix" : "Dinheiro";
    const lines = [
      "Recibo — Rápido Cash",
      `Valor: ${moneyFromCents(receipt.amountCents)}`,
      `Forma de pagamento: ${methodLabel}`,
      `Data: ${formatReceiptDate(receipt.paidAt)}`,
      `Motorista: ${driverName}`,
    ];
    if (receipt.mpOrderId) {
      lines.push(`Pedido: ${receipt.mpOrderId}`);
    }
    const url = `https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`;
    await Linking.openURL(url);
  };

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Recibo" subtitle="Corrida registrada com sucesso" onBack={() => go("home")} />
      <View style={styles.successCircle}>
        <Icon name="checkmark" size={30} color={COLORS.ink} />
      </View>
      <Text style={styles.receiptTitle}>Tudo certo.</Text>
      <Text style={styles.receiptSubtitle}>
        O pagamento foi confirmado e adicionado ao seu saldo de hoje.
      </Text>
      <Card style={styles.receiptCard}>
        <View style={styles.receiptAmountBlock}>
          <Text style={styles.cardKicker}>VALOR RECEBIDO</Text>
          <Text style={styles.receiptAmount}>{moneyFromCents(receipt?.amountCents ?? 0)}</Text>
        </View>
        <View style={styles.receiptLine} />
        <View style={styles.receiptRow}>
          <Text style={styles.receiptKey}>Forma de pagamento</Text>
          <View style={styles.receiptValueLine}>
            <Icon
              name={receipt?.method === "cash" ? "cash-outline" : "qr-code-outline"}
              size={16}
              color={COLORS.green}
            />
            <Text style={styles.receiptValue}>
              {receipt?.method === "cash" ? "Dinheiro" : "Pix"}
            </Text>
          </View>
        </View>
        <View style={styles.receiptRow}>
          <Text style={styles.receiptKey}>Data</Text>
          <Text style={styles.receiptValue}>
            {receipt ? formatReceiptDate(receipt.paidAt) : "—"}
          </Text>
        </View>
        <View style={styles.receiptRow}>
          <Text style={styles.receiptKey}>Motorista</Text>
          <Text style={styles.receiptValue}>{driverName}</Text>
        </View>
      </Card>
      <Button
        label="Enviar no WhatsApp"
        icon="logo-whatsapp"
        onPress={handleSendWhatsApp}
        disabled={!receipt}
      />
      <Button label="Voltar ao início" variant="ghost" onPress={() => go("home")} />
    </ScrollView>
  );
};

const GoalScreen = ({
  go,
  totalCents,
  ridesCount,
  averageTicketCents,
  dailyGoalCents,
  hasActiveRide,
  isAuthenticated,
  onSaveGoal,
}: {
  go: (screen: ScreenName) => void;
  totalCents: number;
  ridesCount: number;
  averageTicketCents: number;
  dailyGoalCents: number | null;
  hasActiveRide: boolean;
  isAuthenticated: boolean;
  onSaveGoal: (goalCents: number | null) => Promise<void>;
}) => {
  const [goalInput, setGoalInput] = useState(
    dailyGoalCents ? (dailyGoalCents / 100).toFixed(2).replace(".", ",") : "",
  );
  const [saving, setSaving] = useState(false);

  const progress =
    dailyGoalCents && dailyGoalCents > 0
      ? Math.min(100, Math.round((totalCents / dailyGoalCents) * 100))
      : 0;
  const remainingCents =
    dailyGoalCents && dailyGoalCents > totalCents ? dailyGoalCents - totalCents : 0;

  const handleSave = async () => {
    const parsed = parseMoneyToCents(goalInput);
    setSaving(true);
    try {
      await onSaveGoal(parsed > 0 ? parsed : null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Meta do dia" subtitle="Acompanhe seu ritmo até o fim do turno" />
      <Card style={styles.goalHero}>
        <Text style={styles.cardKicker}>VALOR FEITO</Text>
        <Text style={styles.goalValue}>{moneyFromCents(totalCents)}</Text>
        <View style={styles.goalTarget}>
          <Text style={styles.goalTargetLabel}>Meta de hoje</Text>
          <Text style={styles.goalTargetValue}>
            {dailyGoalCents ? moneyFromCents(dailyGoalCents) : "Não definida"}
          </Text>
        </View>
        <View style={styles.progressRow}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progress}%` }]} />
          </View>
          <Text style={styles.progressPercentLabel}>{progress}%</Text>
        </View>
        <Text style={styles.goalHint}>
          {!dailyGoalCents
            ? "Defina sua meta abaixo para acompanhar o progresso real."
            : remainingCents === 0
              ? "Meta diária alcançada."
              : `Faltam ${moneyFromCents(remainingCents)} para alcançar sua meta.`}
        </Text>
      </Card>

      <View style={styles.statsGrid}>
        <Card style={styles.smallStat}>
          <Text style={styles.metricLabel}>Corridas</Text>
          <Text style={styles.smallStatValue}>{ridesCount}</Text>
          <Text style={styles.smallStatHint}>confirmadas hoje</Text>
        </Card>
        <Card style={styles.smallStat}>
          <Text style={styles.metricLabel}>Média por corrida</Text>
          <Text style={styles.smallStatValue}>{moneyFromCents(averageTicketCents)}</Text>
          <Text style={styles.smallStatHint}>com base real</Text>
        </Card>
      </View>

      <Card style={{ gap: 12 }}>
        <Text style={styles.sectionTitle}>Definir meta diária</Text>
        <View style={styles.inputShell}>
          <Text style={styles.inputPrefix}>R$</Text>
          <TextInput
            accessibilityLabel="Valor da meta diária"
            keyboardType="decimal-pad"
            value={goalInput}
            onChangeText={setGoalInput}
            style={styles.moneyInput}
            placeholder="0,00"
            placeholderTextColor={COLORS.muted}
          />
        </View>
        <Button
          label={saving ? "Salvando…" : "Salvar meta"}
          icon="checkmark-outline"
          variant="secondary"
          disabled={saving || !isAuthenticated}
          onPress={handleSave}
        />
        {!isAuthenticated ? (
          <Text style={styles.centerHint}>Entre na sua conta nos Ajustes para salvar sua meta.</Text>
        ) : null}
      </Card>

      <Button
        label="Receber uma corrida"
        icon="arrow-forward"
        onPress={() => go("receive")}
        disabled={!hasActiveRide}
      />
    </ScrollView>
  );
};

const SplitScreen = ({
  go,
  activeRide,
  pixFeeCents,
  onStartSplitPart,
}: {
  go: (screen: ScreenName) => void;
  activeRide: ActiveRide | null;
  pixFeeCents: number;
  onStartSplitPart: (part: 1 | 2, partAmountCents: number) => void;
}) => {
  const totalCents = activeRide?.amountCents ?? 0;
  const part1Cents = Math.ceil(totalCents / 2);
  const part2Cents = Math.max(0, totalCents - part1Cents);

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header
        title="Cobrança dividida"
        subtitle="Duas pessoas, dois Pix separados"
        onBack={() => go("home")}
      />
      <Card style={styles.splitTotal}>
        <Text style={styles.cardKicker}>TOTAL DA CORRIDA</Text>
        <Text style={styles.splitTotalValue}>{moneyFromCents(totalCents)}</Text>
        <View style={styles.splitRule}>
          <Icon name="people-outline" size={16} color={COLORS.green} />
          <Text style={styles.splitRuleText}>Dividido entre 2 passageiros</Text>
        </View>
      </Card>
      <View style={styles.splitCards}>
        <Card style={styles.passengerCard}>
          <View style={styles.passengerTop}>
            <View style={styles.passengerNumber}>
              <Text style={styles.passengerNumberText}>01</Text>
            </View>
            <Chip label="Pix separado" color={COLORS.green} />
          </View>
          <Text style={styles.passengerTitle}>Passageiro 1</Text>
          <Text style={styles.passengerAmount}>{moneyFromCents(part1Cents)}</Text>
          {pixFeeCents > 0 ? (
            <Text style={styles.passengerFeeHint}>
              + {moneyFromCents(pixFeeCents)} de taxa = {moneyFromCents(part1Cents + pixFeeCents)} no Pix
            </Text>
          ) : null}
          <Button
            label="Gerar Pix"
            icon="qr-code-outline"
            disabled={part1Cents <= 0}
            onPress={() => onStartSplitPart(1, part1Cents)}
          />
        </Card>
        <Card style={styles.passengerCard}>
          <View style={styles.passengerTop}>
            <View style={[styles.passengerNumber, { backgroundColor: "#1A2430" }]}>
              <Text style={[styles.passengerNumberText, { color: COLORS.blue }]}>02</Text>
            </View>
            <Chip label="Pix separado" color={COLORS.blue} />
          </View>
          <Text style={styles.passengerTitle}>Passageiro 2</Text>
          <Text style={styles.passengerAmount}>{moneyFromCents(part2Cents)}</Text>
          {pixFeeCents > 0 ? (
            <Text style={styles.passengerFeeHint}>
              + {moneyFromCents(pixFeeCents)} de taxa = {moneyFromCents(part2Cents + pixFeeCents)} no Pix
            </Text>
          ) : null}
          <Button
            label="Gerar Pix"
            icon="qr-code-outline"
            variant="secondary"
            disabled={part2Cents <= 0}
            onPress={() => onStartSplitPart(2, part2Cents)}
          />
        </Card>
      </View>
      <Card style={styles.secureNote}>
        <Icon name="information-circle-outline" size={18} color={COLORS.green} />
        <Text style={styles.secureText}>
          Cada QR Code gera uma ordem dinâmica independente no Mercado Pago.
        </Text>
      </Card>
    </ScrollView>
  );
};

const HistoryScreen = ({
  totalCents,
  ridesCount,
  historyByApp,
}: {
  totalCents: number;
  ridesCount: number;
  historyByApp: { name: string; color: string; rides: number; totalCents: number }[];
}) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header title="Histórico" subtitle="Resumo por aplicativo" />
    <View style={styles.historySummary}>
      <View>
        <Text style={styles.cardKicker}>TOTAL DO DIA</Text>
        <Text style={styles.historyTotal}>{moneyFromCents(totalCents)}</Text>
      </View>
      <Chip
        label={`${ridesCount} ${ridesCount === 1 ? "corrida" : "corridas"}`}
        color={COLORS.green}
      />
    </View>
    <Text style={styles.sectionTitle}>Cobranças reais confirmadas</Text>
    {historyByApp.length ? (
      <View style={styles.historyList}>
        {historyByApp.map((app) => (
          <Card key={app.name} style={styles.historyRow}>
            <View style={[styles.historyAppIcon, { backgroundColor: `${app.color}22` }]}>
              <View style={[styles.historyAppDot, { backgroundColor: app.color }]} />
            </View>
            <View style={styles.historyAppCopy}>
              <Text style={styles.historyAppName}>{app.name}</Text>
              <Text style={styles.historyAppRides}>
                {app.rides} {app.rides === 1 ? "corrida" : "corridas"}
              </Text>
            </View>
            <Text style={styles.historyAppValue}>{moneyFromCents(app.totalCents)}</Text>
          </Card>
        ))}
      </View>
    ) : (
      <Card style={styles.emptyCard}>
        <Icon name="time-outline" size={23} color={COLORS.muted} />
        <Text style={styles.emptyTitle}>Histórico vazio</Text>
        <Text style={styles.emptySubtitle}>
          Somente corridas reais confirmadas dos aplicativos ligados nos Ajustes aparecem aqui.
        </Text>
      </Card>
    )}
  </ScrollView>
);

const AccessibilityScreen = ({
  go,
  accessibilityState,
  onRefreshAccessibility,
}: {
  go: (screen: ScreenName) => void;
  accessibilityState: AccessibilityState | null;
  onRefreshAccessibility: () => Promise<void>;
}) => {
  const [consented, setConsented] = useState(false);
  const [waitingForPermission, setWaitingForPermission] = useState(false);
  const openAccessibilitySettings = async () => {
    if (Platform.OS !== "android") return;
    setWaitingForPermission(true);
    if (openNativeAccessibilitySettings()) return;
    await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.ACCESSIBILITY_SETTINGS);
  };
  const enabled = Boolean(accessibilityState?.enabled);
  const batteryOk = Boolean(accessibilityState?.batteryOptimizationIgnored);

  useEffect(() => {
    if (!waitingForPermission || accessibilityState === null) return;
    // Returning from the Android permission screen: leave this screen once the state is known.
    const leave = setTimeout(() => {
      setWaitingForPermission(false);
      go("settings");
    }, 0);
    return () => clearTimeout(leave);
  }, [accessibilityState, go, waitingForPermission]);

  useEffect(() => {
    // The diagnostics screen keeps itself fresh while it is open.
    const timer = setInterval(() => {
      onRefreshAccessibility().catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [onRefreshAccessibility]);

  const lastCapture = accessibilityState?.lastCapture ?? null;
  const rideScreen = accessibilityState?.lastRideScreen ?? null;
  const lastBubble = accessibilityState?.lastBubble ?? null;
  const lastFocus = accessibilityState?.lastFocus ?? null;
  const serviceConnected = Boolean(accessibilityState?.serviceConnected);
  const bubbleShown = Boolean(accessibilityState?.bubbleShown);
  const unknownApps = (accessibilityState?.recentApps ?? [])
    .filter((entry) => !appNameFromPackage(entry.package))
    .sort((a, b) => b.time - a.time)
    .slice(0, 3);
  const shortTime = (time: number) =>
    new Date(time).toLocaleString("pt-BR", { timeStyle: "short", dateStyle: "short" });
  const screenApp = rideScreen
    ? (rideScreen.app ?? appNameFromPackage(rideScreen.package) ?? rideScreen.package)
    : null;
  const captureHasAmount = lastCapture ? lastCapture.hasAmount !== false : false;
  const captureApp = lastCapture
    ? (lastCapture.app ??
      appNameFromPackage(lastCapture.package) ??
      (lastCapture.package === "manual" ? "Botão flutuante" : lastCapture.package))
    : null;
  const money = (value: number | string | null | undefined) =>
    moneyFromCents(Math.round(Number(value ?? 0) * 100));
  const supportedWindows = (rideScreen?.windows ?? []).filter((pkg) => appNameFromPackage(pkg));

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header
        title="Leitura automática"
        subtitle="Ative somente se quiser usar esse recurso"
        onBack={() => go("settings")}
      />
      <View style={styles.accessibilityHero}>
        <View style={styles.accessibilityIcon}>
          <Icon name="eye-outline" size={28} color={COLORS.green} />
        </View>
        <Text style={styles.accessibilityTitle}>Permissão de acessibilidade</Text>
        <Text style={styles.accessibilityIntro}>
          O Rápido Cash lê apenas o valor final exibido no aplicativo de motorista que você
          escolher, depois que você autorizar o serviço no Android. Com a leitura ligada, ao
          finalizar a corrida o Pix abre sozinho com o valor preenchido.
        </Text>
      </View>

      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>1. Status</Text>
        <View style={styles.diagRow}>
          <View style={[styles.connectedDot, enabled && styles.connectedDotOn]} />
          <Text style={styles.diagLabel}>Acessibilidade</Text>
          <Text style={styles.diagValue}>{enabled ? "Ligada" : "Desligada"}</Text>
        </View>
        <View style={styles.diagRow}>
          <View
            style={[styles.connectedDot, enabled && serviceConnected && styles.connectedDotOn]}
          />
          <Text style={styles.diagLabel}>Serviço conectado</Text>
          <Text style={styles.diagValue}>
            {!enabled ? "—" : serviceConnected ? "Sim" : "Não"}
          </Text>
        </View>
        <View style={styles.diagRow}>
          <Icon
            name={bubbleShown ? "radio-button-on" : "radio-button-off"}
            size={14}
            color={bubbleShown ? COLORS.green : COLORS.muted}
          />
          <Text style={styles.diagLabel}>Botão flutuante</Text>
          <Text style={styles.diagValue}>
            {bubbleShown ? "Na tela" : enabled ? "Some sobre o Rápido Cash" : "Desligado"}
          </Text>
        </View>
        <View style={styles.diagRow}>
          <Icon name="information-circle-outline" size={14} color={COLORS.muted} />
          <Text style={styles.diagLabel}>Versão instalada</Text>
          <Text style={styles.diagValue}>{installedVersionLine()}</Text>
        </View>
        {!enabled ? (
          <Text style={styles.accessibilityBody}>
            Ative o serviço em Configurações → Acessibilidade → Rápido Cash para o Pix abrir
            sozinho.
          </Text>
        ) : !serviceConnected ? (
          <Text style={styles.accessibilityBody}>
            A permissão está ligada, mas o serviço não respondeu. Desligue e ligue de novo em
            Configurações → Acessibilidade → Rápido Cash.
          </Text>
        ) : null}
        <Button
          label={enabled ? "Ver nas configurações do Android" : "Religar leitura automática"}
          icon="settings-outline"
          variant={enabled ? "secondary" : "primary"}
          onPress={openAccessibilitySettings}
        />
        <Button
          label="Atualizar status"
          icon="refresh-outline"
          variant="secondary"
          onPress={onRefreshAccessibility}
        />
      </Card>

      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>2. Último aplicativo detectado</Text>
        <View style={styles.diagRow}>
          <Icon name="phone-portrait-outline" size={14} color={COLORS.muted} />
          <Text style={styles.diagLabel}>Pacote</Text>
          <Text style={styles.diagValue} numberOfLines={2}>
            {lastFocus?.package ?? "Nenhum ainda"}
          </Text>
        </View>
        <View style={styles.diagRow}>
          <Icon name="time-outline" size={14} color={COLORS.muted} />
          <Text style={styles.diagLabel}>Horário</Text>
          <Text style={styles.diagValue}>{lastFocus?.time ? shortTime(lastFocus.time) : "—"}</Text>
        </View>
      </Card>

      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>3. Última tela final lida</Text>
        {rideScreen ? (
          <>
            <View style={styles.diagRow}>
              <Icon name="apps-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Aplicativo</Text>
              <Text style={styles.diagValue} numberOfLines={2}>
                {screenApp}
              </Text>
            </View>
            <View style={styles.diagRow}>
              <Icon name="code-slash-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Pacote lido</Text>
              <Text style={styles.diagValue} numberOfLines={2}>
                {rideScreen.package}
              </Text>
            </View>
            {rideScreen.windows && rideScreen.windows.length > 0 ? (
              <View style={styles.diagRow}>
                <Icon name="albums-outline" size={14} color={COLORS.muted} />
                <Text style={styles.diagLabel}>Janelas na tela</Text>
                <Text style={styles.diagValue} numberOfLines={3}>
                  {rideScreen.windows.join(", ")}
                </Text>
              </View>
            ) : null}
            <View style={styles.diagRow}>
              <Icon name="bookmark-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Marcador encontrado</Text>
              <Text style={styles.diagValue} numberOfLines={2}>
                {rideScreen.marker ?? "Nenhum"}
              </Text>
            </View>
            <View style={styles.diagRow}>
              <Icon name="list-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Valores achados na tela</Text>
              <Text style={styles.diagValue} numberOfLines={3}>
                {rideScreen.amounts.length > 0
                  ? rideScreen.amounts.map((value) => money(value)).join(", ")
                  : "Nenhum"}
              </Text>
            </View>
            <View style={styles.diagRow}>
              <Icon name="time-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Horário</Text>
              <Text style={styles.diagValue}>{shortTime(rideScreen.time)}</Text>
            </View>
          </>
        ) : (
          <Text style={styles.accessibilityBody}>
            Nenhuma tela de aplicativo de motorista lida ainda. Finalize uma corrida ou abra o
            aplicativo de motorista com a leitura ligada.
          </Text>
        )}
      </Card>

      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>4. Motivo da última leitura</Text>
        <Text style={styles.accessibilityBody}>
          {rideScreen ? rideReasonText(rideScreen.reason) : "Ainda sem leitura desta tela."}
        </Text>
        {rideScreen && supportedWindows.length > 0 && !appNameFromPackage(rideScreen.package) ? (
          <Text style={styles.accessibilityBody}>
            Janela errada: o aplicativo de motorista estava na tela, mas a janela lida foi {rideScreen.package}.
          </Text>
        ) : null}
        {lastCapture ? (
          <Text style={styles.accessibilityBody}>
            {lastCapture.manual
              ? captureHasAmount
                ? `Botão flutuante: valor ${money(lastCapture.amount)} lido na tela do ${captureApp}.`
                : "Botão flutuante: nenhum valor encontrado na tela, a cobrança abriu para digitar."
              : `Pix aberto sozinho com ${money(lastCapture.amount)} · ${captureApp}.`}
          </Text>
        ) : null}
        {unknownApps.length > 0 ? (
          <Text style={styles.accessibilityBody}>
            Aplicativo ainda não reconhecido: {unknownApps.map((entry) => entry.package).join(", ")}.
            Envie esse nome no suporte para incluirmos a leitura.
          </Text>
        ) : null}
      </Card>

      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>5. Última captura do botão flutuante</Text>
        {lastBubble ? (
          <>
            <View style={styles.diagRow}>
              <Icon name="code-slash-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Pacote</Text>
              <Text style={styles.diagValue} numberOfLines={2}>
                {lastBubble.package ?? "Nenhum"}
              </Text>
            </View>
            <View style={styles.diagRow}>
              <Icon name="cash-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Valor lido</Text>
              <Text style={styles.diagValue}>
                {lastBubble.hasAmount && lastBubble.amount ? money(lastBubble.amount) : "Sem valor"}
              </Text>
            </View>
            <View style={styles.diagRow}>
              <Icon name="time-outline" size={14} color={COLORS.muted} />
              <Text style={styles.diagLabel}>Horário</Text>
              <Text style={styles.diagValue}>{shortTime(lastBubble.time)}</Text>
            </View>
          </>
        ) : (
          <Text style={styles.accessibilityBody}>O botão flutuante ainda não foi tocado.</Text>
        )}
      </Card>

      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>Manter funcionando sempre</Text>
        <Text style={styles.accessibilityBody}>
          {batteryOk
            ? "Segundo plano liberado: o Android não desliga a leitura automática para economizar bateria."
            : "Sem a permissão de bateria, o Android pode desligar a leitura sozinho. Libere o uso em segundo plano."}
        </Text>
        {!batteryOk ? (
          <Button
            label="Permitir em segundo plano"
            icon="battery-charging-outline"
            onPress={() => openBatterySettings()}
          />
        ) : null}
        <Text style={styles.accessibilityBody}>
          A notificação fixa “Rápido Cash — verificando se a acessibilidade está ativa” mostra a todo
          momento se a leitura está ligada. Deixe a notificação liberada.
        </Text>
        <Button
          label="Liberar notificação"
          icon="notifications-outline"
          variant="secondary"
          onPress={openNotificationSettings}
        />
      </Card>
      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>O que será lido</Text>
        <View style={styles.accessibilityBullet}>
          <Icon name="checkmark-circle-outline" size={17} color={COLORS.green} />
          <Text style={styles.accessibilityBulletText}>
            Somente o texto do valor final da corrida.
          </Text>
        </View>
        <View style={styles.accessibilityBullet}>
          <Icon name="checkmark-circle-outline" size={17} color={COLORS.green} />
          <Text style={styles.accessibilityBulletText}>
            Apenas para preencher a cobrança Pix automaticamente.
          </Text>
        </View>
        <View style={styles.accessibilityBullet}>
          <Icon name="close-circle-outline" size={17} color={COLORS.red} />
          <Text style={styles.accessibilityBulletText}>
            Não lê mensagens, contatos, localização, senhas ou outros conteúdos.
          </Text>
        </View>
      </Card>
      <Card style={styles.accessibilityCard}>
        <Text style={styles.accessibilityCardTitle}>Você continua no controle</Text>
        <Text style={styles.accessibilityBody}>
          O serviço só funciona depois do seu consentimento e da ativação manual nas configurações
          de Acessibilidade do Android. Para desligar, abra Configurações → Acessibilidade → Rápido
          Cash e desative o serviço.
        </Text>
      </Card>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: consented }}
        onPress={() => setConsented((value) => !value)}
        style={styles.consentRow}
      >
        <View style={[styles.checkbox, consented && styles.checkboxChecked]}>
          {consented ? <Icon name="checkmark" size={15} color={COLORS.ink} /> : null}
        </View>
        <Text style={styles.consentText}>
          Li e concordo com essa leitura limitada do valor final da corrida.
        </Text>
      </Pressable>
      {!enabled ? (
        <Button
          label="Continuar para ativar"
          icon="settings-outline"
          onPress={openAccessibilitySettings}
          disabled={!consented}
        />
      ) : null}
      {Platform.OS !== "android" ? (
        <Text style={styles.centerHint}>
          A ativação do serviço está disponível somente na build Android.
        </Text>
      ) : null}
    </ScrollView>
  );
};

const AuthGateScreen = ({ onAuthSuccess }: { onAuthSuccess: () => Promise<void> }) => {
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [formName, setFormName] = useState("");
  const [formWhatsapp, setFormWhatsapp] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const loginWhatsappMutation = trpc.auth.loginWhatsapp.useMutation();
  const registerWhatsappMutation = trpc.auth.registerWhatsapp.useMutation();

  const handleWhatsappAuth = async () => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const appVersion = Constants.expoConfig?.version ?? "1.0.0";
      const res =
        authMode === "register"
          ? await registerWhatsappMutation.mutateAsync({
              name: formName,
              whatsapp: formWhatsapp,
              password: formPassword,
              appVersion,
            })
          : await loginWhatsappMutation.mutateAsync({
              whatsapp: formWhatsapp,
              password: formPassword,
              appVersion,
            });

      if (Platform.OS !== "web" && res.sessionToken) {
        await Auth.setSessionToken(res.sessionToken);
        await Auth.setUserInfo({
          id: res.user.id,
          openId: res.user.openId,
          name: res.user.name,
          email: res.user.email,
          loginMethod: res.user.loginMethod,
          lastSignedIn: new Date(res.user.lastSignedIn),
        });
      }
      setFormPassword("");
      await onAuthSuccess();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Não foi possível entrar na sua conta.");
    } finally {
      setAuthSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.authGateContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.authHero}>
          <Image source={RAPIDO_CASH_LOGO} style={styles.authLogo} resizeMode="contain" />
          <Text style={styles.authBrand}>Rápido Cash</Text>
          <Text style={styles.authSubtitle}>
            Entre ou crie sua conta para cobrar corridas com Pix dinâmico.
          </Text>
        </View>

        <Card style={styles.mpCard}>
          <View style={styles.quickCashRow}>
            <Pressable
              onPress={() => {
                setAuthMode("login");
                setAuthError(null);
              }}
              style={[styles.cashChip, authMode === "login" && styles.cashChipActive]}
            >
              <Text
                style={[styles.cashChipText, authMode === "login" && styles.cashChipTextActive]}
              >
                Entrar
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setAuthMode("register");
                setAuthError(null);
              }}
              style={[styles.cashChip, authMode === "register" && styles.cashChipActive]}
            >
              <Text
                style={[styles.cashChipText, authMode === "register" && styles.cashChipTextActive]}
              >
                Criar conta
              </Text>
            </Pressable>
          </View>

          {authMode === "register" ? (
            <TextInput
              accessibilityLabel="Nome completo"
              value={formName}
              onChangeText={setFormName}
              placeholder="Seu nome completo"
              placeholderTextColor={COLORS.muted}
              style={styles.textField}
            />
          ) : null}

          <TextInput
            accessibilityLabel="WhatsApp com DDD"
            keyboardType="phone-pad"
            value={formWhatsapp}
            onChangeText={setFormWhatsapp}
            placeholder="WhatsApp com DDD (ex.: 11999999999)"
            placeholderTextColor={COLORS.muted}
            style={styles.textField}
          />

          <TextInput
            accessibilityLabel="Senha"
            secureTextEntry
            value={formPassword}
            onChangeText={setFormPassword}
            placeholder="Senha (mínimo 6 caracteres)"
            placeholderTextColor={COLORS.muted}
            style={styles.textField}
          />

          {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

          <Button
            label={
              authSubmitting
                ? "Aguarde…"
                : authMode === "register"
                  ? "Criar conta"
                  : "Entrar"
            }
            icon="log-in-outline"
            disabled={authSubmitting}
            onPress={handleWhatsappAuth}
          />

          <View style={styles.authDividerRow}>
            <View style={styles.authDividerLine} />
            <Text style={styles.authDividerText}>ou</Text>
            <View style={styles.authDividerLine} />
          </View>

          <Button
            label="Entrar com Google"
            icon="logo-google"
            variant="secondary"
            onPress={() => startOAuthLogin()}
          />
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const SettingsScreen = ({
  go,
  userName,
  userEmail,
  onLogout,
  mpStatus,
  mpBanner,
  onStartMpOAuth,
  onDisconnectMp,
  mpActionPending,
  workApps,
  onToggleWorkApp,
  accessibilityState,
}: {
  accessibilityState: AccessibilityState | null;
  go: (screen: ScreenName) => void;
  userName: string | null;
  userEmail: string | null;
  onLogout: () => Promise<void>;
  mpStatus:
    | {
        connected: boolean;
        oauthConfigured: boolean;
        mpUserId: string | null;
        mpEmail: string | null;
        mpNickname: string | null;
        externalPosId: string | null;
      }
    | undefined;
  mpBanner: { type: "success" | "error"; text: string } | null;
  onStartMpOAuth: () => Promise<void>;
  onDisconnectMp: () => Promise<void>;
  mpActionPending: boolean;
  workApps: Record<string, boolean>;
  onToggleWorkApp: (appName: string) => void;
}) => {
  const connected = Boolean(mpStatus?.connected);
  const readingEnabled = Boolean(accessibilityState?.enabled);
  const readingConnected = Boolean(accessibilityState?.serviceConnected);
  const lastReadingTime = accessibilityState?.lastCapture?.time ?? accessibilityState?.lastRideScreen?.time;
  const readingSummary = !readingEnabled
    ? "Desligada"
    : !readingConnected
      ? "Ligada, serviço parado"
      : lastReadingTime
        ? `Ativa · última leitura ${new Date(lastReadingTime).toLocaleTimeString("pt-BR", { timeStyle: "short" })}`
        : "Ativa · nenhuma leitura ainda";

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Ajustes" subtitle="Deixe o Rápido Cash com a sua rotina" />

      <Text style={styles.sectionTitle}>Perfil</Text>
      <Card style={styles.mpCard}>
        <View style={styles.mpBrand}>
          <View style={[styles.mpLogo, { backgroundColor: COLORS.greenSoft }]}>
            <Icon name="person-outline" size={21} color={COLORS.green} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.mpTitle}>{userName || "Motorista autenticado"}</Text>
            <Text style={styles.mpSubtitle}>{userEmail || "Sessão ativa no servidor"}</Text>
          </View>
        </View>
        <Button label="Sair da conta" icon="log-out-outline" variant="secondary" onPress={onLogout} />
      </Card>

      <Text style={styles.sectionTitle}>Conta para receber</Text>
      <Card style={styles.mpCard}>
        <View style={styles.mpBrand}>
          <View style={styles.mpLogo}>
            <Text style={styles.mpLogoText}>M</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.mpTitle}>Mercado Pago</Text>
            <Text style={styles.mpSubtitle}>
              {connected
                ? mpStatus?.mpEmail || mpStatus?.mpNickname || `Conta ${mpStatus?.mpUserId}`
                : "Autorização OAuth real necessária para conectar"}
            </Text>
          </View>
        </View>

        <View style={[styles.connectedBadge, connected && styles.connectedBadgeOn]}>
          <View style={[styles.connectedDot, connected && styles.connectedDotOn]} />
          <Text style={[styles.connectedText, connected && styles.connectedTextOn]}>
            {connected ? "Conectada" : "Não conectada"}
          </Text>
        </View>

        {mpBanner ? (
          <Text
            style={[
              styles.bannerText,
              mpBanner.type === "error" ? { color: COLORS.red } : { color: COLORS.green },
            ]}
          >
            {mpBanner.text}
          </Text>
        ) : null}

        {connected ? (
          <>
            {mpStatus?.externalPosId ? (
              <Text style={styles.settingsNoteText}>Caixa QR ativo: {mpStatus.externalPosId}</Text>
            ) : null}
            <Button
              label={mpActionPending ? "Desconectando…" : "Desconectar Mercado Pago"}
              icon="unlink-outline"
              variant="danger"
              disabled={mpActionPending}
              onPress={onDisconnectMp}
            />
          </>
        ) : (
          <>
            <Text style={styles.settingsNoteText}>
              Tenha o aplicativo do Mercado Pago instalado e logado para conectar em segundos.
            </Text>
            <Button
              label={
                mpActionPending ? "Abrindo Mercado Pago…" : "Conectar conta do Mercado Pago"
              }
              icon="link-outline"
              disabled={mpActionPending}
              onPress={onStartMpOAuth}
            />
          </>
        )}
      </Card>

      <Text style={styles.sectionTitle}>Automação da cobrança</Text>
      <Pressable
        onPress={() => go("accessibility")}
        style={({ pressed }) => [styles.accessibilitySetting, pressed && styles.pressed]}
      >
        <View style={styles.accessibilitySettingIcon}>
          <Icon name="eye-outline" size={21} color={COLORS.green} />
        </View>
        <View style={styles.accessibilitySettingCopy}>
          <Text style={styles.accessibilitySettingTitle}>Leitura automática da corrida</Text>
          <Text style={styles.accessibilitySettingSubtitle}>
            Ler o valor final e abrir o Pix sozinho
          </Text>
          <Text
            style={[
              styles.accessibilitySettingSubtitle,
              { color: readingEnabled && readingConnected ? COLORS.green : COLORS.muted, marginTop: 2 },
            ]}
          >
            {readingSummary}
          </Text>
        </View>
        <Icon name="chevron-forward" size={19} color={COLORS.muted} />
      </Pressable>

      <Text style={styles.sectionTitle}>Aplicativos em que trabalho</Text>
      <Card style={styles.appsSettings}>
        {appCatalog.map((app) => (
          <View key={app.name} style={styles.appSettingRow}>
            <View style={[styles.settingDot, { backgroundColor: app.color }]} />
            <Text style={styles.appSettingName}>{app.name}</Text>
            <Toggle value={Boolean(workApps[app.name])} onPress={() => onToggleWorkApp(app.name)} />
          </View>
        ))}
      </Card>

      <Card style={styles.settingsNote}>
        <Icon name="lock-closed-outline" size={16} color={COLORS.muted} />
        <Text style={styles.settingsNoteText}>
          Sua autorização do Mercado Pago fica protegida no servidor e é usada somente para gerar
          cobranças Pix dinâmicas no Rápido Cash.
        </Text>
      </Card>

      <Text style={styles.centerHint}>Rápido Cash · versão {installedVersionLine()}</Text>
    </ScrollView>
  );
};

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const router = useRouter();
  const routeParams = useLocalSearchParams<{
    mp_status?: string;
    mp_reason?: string;
    capture_amount?: string;
    capture_source?: string;
    capture_manual?: string;
  }>();
  const { user, loading: authLoading, isAuthenticated, logout, refresh: refreshAuth } = useAuth();
  const utils = trpc.useUtils();

  const [initialWebMpStatus] = useState<string | null>(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("mp_status");
  });
  const [screen, setScreen] = useState<ScreenName>(() =>
    initialWebMpStatus ? "settings" : "home",
  );
  const [activeRide, setActiveRide] = useState<ActiveRide | null>(null);
  const [lastReceipt, setLastReceipt] = useState<ReceiptData | null>(null);
  const [localWorkApps, setLocalWorkApps] = useState<Record<string, boolean>>(defaultWorkApps);
  const [mpBanner, setMpBanner] = useState<{ type: "success" | "error"; text: string } | null>(
    () => {
      if (initialWebMpStatus === "connected") {
        return { type: "success", text: "Conta do Mercado Pago conectada com sucesso." };
      }
      if (initialWebMpStatus) {
        return {
          type: "error",
          text: MP_CONNECT_FAILED_MESSAGE,
        };
      }
      return null;
    },
  );
  const [mpActionPending, setMpActionPending] = useState(false);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const { accessibilityState, refreshAccessibility } = useAccessibilityStatus(isAuthenticated);
  const accessibilityOff =
    Platform.OS === "android" &&
    isAccessibilitySupported &&
    accessibilityState !== null &&
    !accessibilityState.enabled;

  const dashboardQuery = trpc.driver.dashboard.useQuery(undefined, {
    enabled: isAuthenticated,
  });
  const mpStatusQuery = trpc.mercadopago.status.useQuery(undefined, {
    enabled: isAuthenticated,
  });
  const publicConfigQuery = trpc.driver.publicConfig.useQuery();

  const startOAuthMutation = trpc.mercadopago.startOAuth.useMutation();
  const disconnectMpMutation = trpc.mercadopago.disconnect.useMutation();
  const updateSettingsMutation = trpc.driver.updateSettings.useMutation();
  const reportDeviceMutation = trpc.driver.reportDevice.useMutation();
  const reportedDeviceRef = useRef(false);

  useEffect(() => {
    if (!isAuthenticated || reportedDeviceRef.current) return;
    reportedDeviceRef.current = true;
    const report = async () => {
      const appVersion = Constants.expoConfig?.version ?? "1.0.0";
      let expoPushToken: string | null = null;
      if (Platform.OS !== "web") {
        try {
          const perms = await Notifications.getPermissionsAsync();
          let finalStatus = perms.status;
          if (finalStatus !== "granted") {
            const req = await Notifications.requestPermissionsAsync();
            finalStatus = req.status;
          }
          if (finalStatus === "granted") {
            const tokenObj = await Notifications.getExpoPushTokenAsync();
            expoPushToken = tokenObj.data ?? null;
          }
        } catch {
          // Push token registration is optional in non-EAS environments.
        }
      }
      try {
        await reportDeviceMutation.mutateAsync({ appVersion, expoPushToken });
      } catch {
        // Non-fatal telemetry.
      }
    };
    report();
  }, [isAuthenticated, reportDeviceMutation]);

  const mpConnected = Boolean(isAuthenticated && mpStatusQuery.data?.connected);
  const workApps = dashboardQuery.data?.settings.enabledApps ?? localWorkApps;

  const workAppsRef = useRef(workApps);
  useEffect(() => {
    workAppsRef.current = workApps;
  }, [workApps]);

  const mpConnectedRef = useRef(mpConnected);
  useEffect(() => {
    mpConnectedRef.current = mpConnected;
  }, [mpConnected]);

  const startRideFromCapture = useCallback((amountCents: number, sourcePackage: string | null) => {
    const appName = appNameFromPackage(sourcePackage);
    if (appName && workAppsRef.current[appName] === false) {
      // Ride from an app turned OFF in Ajustes never starts a charge or enters history.
      setActiveRide(null);
      setScreen("home");
      setCaptureNotice(`Corrida da ${appName} não cobrada: ative ${appName} nos Ajustes.`);
      return;
    }
    setCaptureNotice(null);
    if (amountCents <= 0) {
      // Floating button without a readable value: Pix screen with the value field ready.
      setActiveRide(null);
      setScreen(mpConnectedRef.current ? "pix" : "receive");
      return;
    }
    setActiveRide({
      amountCents,
      sourcePackage,
      appName,
      splitPart: null,
      splitGroupId: null,
    });
    setScreen(mpConnectedRef.current ? "pix" : "receive");
  }, []);

  // Refresh Mercado Pago status whenever the app returns to foreground (e.g. from the Mercado Pago app).
  useEffect(() => {
    if (!isAuthenticated || Platform.OS === "web") return;
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        utils.mercadopago.status.refetch().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, [isAuthenticated, utils]);

  // Handle Expo Router redirects from app/mp-callback.tsx and app/capture.tsx.
  const handledRouteParamRef = useRef<string>("");
  useEffect(() => {
    const mpStatusParam = typeof routeParams.mp_status === "string" ? routeParams.mp_status : "";
    const mpReasonParam = typeof routeParams.mp_reason === "string" ? routeParams.mp_reason : "";
    const captureAmountParam =
      typeof routeParams.capture_amount === "string" ? routeParams.capture_amount : "";
    const captureSourceParam =
      typeof routeParams.capture_source === "string" ? routeParams.capture_source : null;
    const captureManualParam =
      typeof routeParams.capture_manual === "string" && routeParams.capture_manual === "1";

    const key = `${mpStatusParam}|${mpReasonParam}|${captureAmountParam}|${captureSourceParam ?? ""}|${captureManualParam ? "m" : ""}`;
    if (!key.replace(/\|/g, "") || handledRouteParamRef.current === key) return;
    handledRouteParamRef.current = key;

    if (mpStatusParam) {
      Promise.resolve().then(() => {
        if (mpStatusParam === "connected") {
          setMpBanner({
            type: "success",
            text: "Conta do Mercado Pago conectada com sucesso.",
          });
        } else {
          setMpBanner({
            type: "error",
            text: mpConnectionErrorText(mpReasonParam),
          });
        }
        setScreen("settings");
        router.setParams({ mp_status: undefined, mp_reason: undefined });
      });
      utils.mercadopago.status.refetch().catch(() => undefined);
      utils.driver.dashboard.invalidate().catch(() => undefined);
      return;
    }

    if (captureAmountParam) {
      const capture = parseCaptureQuery({
        amount: captureAmountParam,
        source: captureSourceParam ?? undefined,
        manual: captureManualParam ? "1" : undefined,
      });
      Promise.resolve().then(() => {
        if (capture) startRideFromCapture(capture.amountCents, capture.sourcePackage);
        router.setParams({
          capture_amount: undefined,
          capture_source: undefined,
          capture_manual: undefined,
        });
      });
    }
  }, [
    routeParams.capture_manual,
    routeParams.capture_amount,
    routeParams.capture_source,
    routeParams.mp_reason,
    routeParams.mp_status,
    router,
    startRideFromCapture,
    utils,
  ]);

  // Handle native deep links: AccessibilityService capture & Mercado Pago OAuth return.
  useEffect(() => {
    const handleIncomingUrl = (url: string | null | undefined) => {
      if (!url) return;
      try {
        const parsed = new URL(url);
        const hostOrPath = `${parsed.hostname}${parsed.pathname}`.toLowerCase();

        if (hostOrPath.includes("mp-callback")) {
          const status = parsed.searchParams.get("status");
          const reason = parsed.searchParams.get("reason");
          if (status === "connected") {
            setMpBanner({
              type: "success",
              text: "Conta do Mercado Pago conectada com sucesso.",
            });
          } else {
            setMpBanner({
              type: "error",
              text: mpConnectionErrorText(reason),
            });
          }
          utils.mercadopago.status.refetch().catch(() => undefined);
          utils.driver.dashboard.invalidate();
          setScreen("settings");
          return;
        }

        const amountParam = parsed.searchParams.get("amount");
        const manualParam = parsed.searchParams.get("manual");
        if (amountParam || manualParam === "1") {
          const capture = parseCaptureQuery({
            amount: amountParam ?? undefined,
            source: parsed.searchParams.get("source") ?? undefined,
            sourcePackage: parsed.searchParams.get("sourcePackage") ?? undefined,
            manual: manualParam ?? undefined,
          });
          if (capture) startRideFromCapture(capture.amountCents, capture.sourcePackage);
        }
      } catch {
        // Ignore unrelated deep links.
      }
    };

    Linking.getInitialURL().then(handleIncomingUrl).catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => handleIncomingUrl(url));
    return () => subscription.remove();
  }, [startRideFromCapture, utils]);

  // Handle web return from Mercado Pago OAuth (?mp_status=connected|error).
  useEffect(() => {
    if (!initialWebMpStatus || Platform.OS !== "web" || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    utils.mercadopago.status.invalidate();
    params.delete("mp_status");
    const nextSearch = params.toString();
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`,
    );
  }, [initialWebMpStatus, utils]);

  const handleStartMpOAuth = async () => {
    setMpBanner(null);
    setMpActionPending(true);
    try {
      const returnOrigin =
        Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : undefined;
      const { authorizeUrl } = await startOAuthMutation.mutateAsync({
        platform: Platform.OS === "web" ? "web" : "native",
        returnOrigin,
      });

      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.location.href = authorizeUrl;
        return;
      }

      const result = await WebBrowser.openAuthSessionAsync(
        authorizeUrl,
        "manuscomrapidocashapp://mp-callback",
        { createTask: false, showInRecents: false },
      );
      if (result.type === "success" && result.url) {
        const parsed = new URL(result.url);
        if (parsed.searchParams.get("status") === "connected") {
          setMpBanner({ type: "success", text: "Conta do Mercado Pago conectada com sucesso." });
        } else {
          setMpBanner({
            type: "error",
            text: mpConnectionErrorText(parsed.searchParams.get("reason")),
          });
        }
      }
      await utils.mercadopago.status.refetch();
      await utils.driver.dashboard.invalidate();
    } catch {
      setMpBanner({
        type: "error",
        text: MP_CONNECT_FAILED_MESSAGE,
      });
    } finally {
      setMpActionPending(false);
    }
  };

  const handleDisconnectMp = async () => {
    setMpBanner(null);
    setMpActionPending(true);
    try {
      await disconnectMpMutation.mutateAsync();
      await utils.mercadopago.status.invalidate();
      setMpBanner({ type: "success", text: "Conta do Mercado Pago desconectada." });
    } catch (err) {
      setMpBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao desconectar a conta.",
      });
    } finally {
      setMpActionPending(false);
    }
  };

  const handleToggleWorkApp = async (appName: string) => {
    const next = { ...workApps, [appName]: !workApps[appName] };
    setLocalWorkApps(next);
    if (!isAuthenticated) return;
    try {
      await updateSettingsMutation.mutateAsync({ enabledApps: next });
      await utils.driver.dashboard.invalidate();
    } catch {
      await utils.driver.dashboard.invalidate();
    }
  };

  const handleSaveDailyGoal = async (dailyGoalCents: number | null) => {
    if (!isAuthenticated) return;
    await updateSettingsMutation.mutateAsync({ dailyGoalCents });
    await utils.driver.dashboard.invalidate();
  };

  const handleChargeConfirmed = useCallback(
    (receipt: ReceiptData) => {
      setLastReceipt(receipt);
      setActiveRide((current) => (current?.splitPart === 1 ? current : null));
      utils.driver.dashboard.invalidate();
      setScreen("receipt");
    },
    [utils],
  );

  const handleStartSplitPart = (part: 1 | 2, partAmountCents: number) => {
    if (!activeRide) return;
    setActiveRide({
      ...activeRide,
      amountCents: partAmountCents,
      splitPart: part,
      splitGroupId: activeRide.splitGroupId ?? `split_${Date.now()}`,
    });
    setScreen("pix");
  };

  const driverName = user?.name?.trim() || "Motorista";
  const driverFirstName = user?.name?.trim() ? user.name.trim().split(/\s+/)[0] : null;
  const totalCents = dashboardQuery.data?.todayTotalCents ?? 0;
  const ridesCount = dashboardQuery.data?.todayRidesCount ?? 0;
  const averageTicketCents = dashboardQuery.data?.averageTicketCents ?? 0;
  const dailyGoalCents = dashboardQuery.data?.settings.dailyGoalCents ?? null;
  const lastPaidCharge = dashboardQuery.data?.lastPaidCharge ?? null;
  const historyByApp = dashboardQuery.data?.historyByApp ?? [];
  const pixFeeCents =
    dashboardQuery.data?.pixFeeCents ?? publicConfigQuery.data?.pixFeeCents ?? 100;
  const latestBroadcast = dashboardQuery.data?.latestBroadcast ?? null;

  const isFlow = !["home", "history", "goal", "settings"].includes(screen);
  const go = (next: ScreenName) => setScreen(next);

  const renderScreen = () => {
    switch (screen) {
      case "receive":
        return (
          <ReceiveScreen
            go={go}
            activeRide={activeRide}
            mpConnected={mpConnected}
            pixFeeCents={pixFeeCents}
          />
        );
      case "pix":
        return (
          <PixScreen
            go={go}
            activeRide={activeRide}
            isAuthenticated={isAuthenticated}
            mpConnected={mpConnected}
            pixFeeCents={pixFeeCents}
            onConfirmed={handleChargeConfirmed}
          />
        );
      case "cash":
        return (
          <CashScreen
            go={go}
            activeRide={activeRide}
            isAuthenticated={isAuthenticated}
            onConfirmed={handleChargeConfirmed}
          />
        );
      case "receipt":
        return <ReceiptScreen go={go} receipt={lastReceipt} driverName={driverName} />;
      case "goal":
        return (
          <GoalScreen
            go={go}
            totalCents={totalCents}
            ridesCount={ridesCount}
            averageTicketCents={averageTicketCents}
            dailyGoalCents={dailyGoalCents}
            hasActiveRide={Boolean(activeRide && activeRide.amountCents > 0)}
            isAuthenticated={isAuthenticated}
            onSaveGoal={handleSaveDailyGoal}
          />
        );
      case "split":
        return (
          <SplitScreen
            go={go}
            activeRide={activeRide}
            pixFeeCents={pixFeeCents}
            onStartSplitPart={handleStartSplitPart}
          />
        );
      case "history":
        return (
          <HistoryScreen
            totalCents={totalCents}
            ridesCount={ridesCount}
            historyByApp={historyByApp}
          />
        );
      case "settings":
        return (
          <SettingsScreen
            go={go}
            userName={user?.name ?? null}
            userEmail={user?.email ?? null}
            onLogout={logout}
            mpStatus={mpStatusQuery.data}
            mpBanner={mpBanner}
            onStartMpOAuth={handleStartMpOAuth}
            onDisconnectMp={handleDisconnectMp}
            mpActionPending={mpActionPending}
            workApps={workApps}
            onToggleWorkApp={handleToggleWorkApp}
            accessibilityState={accessibilityState}
          />
        );
      case "accessibility":
        return (
          <AccessibilityScreen
            go={go}
            accessibilityState={accessibilityState}
            onRefreshAccessibility={refreshAccessibility}
          />
        );
      default:
        return (
          <HomeDashboard
            go={go}
            driverFirstName={driverFirstName}
            totalCents={totalCents}
            ridesCount={ridesCount}
            averageTicketCents={averageTicketCents}
            dailyGoalCents={dailyGoalCents}
            lastPaidCharge={lastPaidCharge}
            activeRide={activeRide}
            mpConnected={mpConnected}
            latestBroadcast={latestBroadcast}
            accessibilityOff={accessibilityOff}
            accessibilityState={accessibilityState}
            onEnableAccessibility={() => {
              if (!openNativeAccessibilitySettings() && Platform.OS === "android") {
                IntentLauncher.startActivityAsync(
                  IntentLauncher.ActivityAction.ACCESSIBILITY_SETTINGS,
                ).catch(() => undefined);
              }
            }}
            captureNotice={captureNotice}
          />
        );
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "left", "right"]}>
      <StatusBar style="light" />
      <View style={[styles.appShell, { maxWidth: width > 620 ? 520 : undefined }]}>
        {authLoading ? (
          <View style={styles.splashContainer}>
            <Image source={RAPIDO_CASH_LOGO} style={styles.authLogo} resizeMode="contain" />
            <ActivityIndicator size="large" color={COLORS.green} />
          </View>
        ) : !isAuthenticated ? (
          <AuthGateScreen
            onAuthSuccess={async () => {
              reportedDeviceRef.current = false;
              await refreshAuth();
              await utils.driver.dashboard.invalidate();
              await utils.mercadopago.status.invalidate();
              setScreen("home");
            }}
          />
        ) : (
          <>
            <View style={styles.mainContent}>{renderScreen()}</View>
            {!isFlow ? (
              <View style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
                <BottomNav screen={screen} onChange={go} />
              </View>
            ) : null}
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.ink },
  appShell: { flex: 1, width: "100%", alignSelf: "center", backgroundColor: COLORS.ink },
  mainContent: { flex: 1 },
  scrollContent: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 30, gap: 16 },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 20,
  },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  brandMark: { width: 40, height: 40, borderRadius: 12 },
  brandName: { color: COLORS.text, fontSize: 17, fontWeight: "800", letterSpacing: -0.3 },
  brandCaption: { color: COLORS.muted, fontSize: 10, marginTop: 1, letterSpacing: 0.5 },
  circleButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
  },
  greetingBlock: { gap: 5 },
  eyebrow: { color: COLORS.green, fontSize: 10, fontWeight: "800", letterSpacing: 1.3 },
  greeting: { color: COLORS.text, fontSize: 29, fontWeight: "800", letterSpacing: -0.8 },
  helper: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  card: {
    backgroundColor: COLORS.panel,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
  },
  emptyCard: { alignItems: "center", gap: 10, paddingVertical: 24 },
  emptyTitle: { color: COLORS.text, fontSize: 15, fontWeight: "800", textAlign: "center" },
  emptySubtitle: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    marginBottom: 4,
  },
  balanceCard: { marginTop: 6, gap: 12 },
  balanceTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  cardKicker: { color: COLORS.muted, fontSize: 10, fontWeight: "800", letterSpacing: 1.15 },
  chip: {
    borderRadius: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontSize: 11, fontWeight: "700" },
  balanceValue: { color: COLORS.text, fontSize: 41, fontWeight: "900", letterSpacing: -1.5 },
  balanceTrend: { flexDirection: "row", alignItems: "center", gap: 6 },
  balanceTrendText: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  metricsRow: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 15,
    gap: 38,
  },
  metric: { gap: 4 },
  metricLabel: { color: COLORS.muted, fontSize: 11, fontWeight: "600" },
  metricValue: { color: COLORS.text, fontSize: 17, fontWeight: "800" },
  metricValueAccent: { color: COLORS.green },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 8,
  },
  sectionTitle: { color: COLORS.text, fontSize: 16, fontWeight: "800", letterSpacing: -0.2 },
  sectionAction: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  lastRideCard: { gap: 15 },
  rideTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rideApp: { flexDirection: "row", alignItems: "center", gap: 8 },
  appDot: { width: 9, height: 9, borderRadius: 5 },
  rideAppName: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  rideTime: { color: COLORS.muted, fontSize: 12 },
  rideMain: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 10,
  },
  rideLabel: { color: COLORS.text, fontSize: 18, fontWeight: "800", marginBottom: 5 },
  rideRoute: { color: COLORS.muted, fontSize: 12 },
  rideAmount: { color: COLORS.green, fontSize: 22, fontWeight: "900" },
  rideDivider: { height: 1, backgroundColor: COLORS.border },
  button: {
    minHeight: 51,
    width: "100%",
    borderRadius: 16,
    backgroundColor: COLORS.green,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    paddingHorizontal: 18,
  },
  buttonSecondary: {
    backgroundColor: COLORS.panelElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  buttonGhost: { backgroundColor: "transparent", minHeight: 40 },
  buttonDanger: {
    backgroundColor: "#261515",
    borderWidth: 1,
    borderColor: "#4D2323",
  },
  buttonDisabled: { opacity: 0.55 },
  buttonText: { color: COLORS.ink, fontSize: 14, fontWeight: "800" },
  buttonTextSecondary: { color: COLORS.text },
  buttonTextDisabled: { color: COLORS.muted },
  pressed: { opacity: 0.72 },
  quickGrid: { flexDirection: "row", gap: 10 },
  quickCard: {
    flex: 1,
    minHeight: 132,
    padding: 14,
    borderRadius: 19,
    borderColor: COLORS.border,
    borderWidth: 1,
    backgroundColor: COLORS.panel,
    gap: 7,
  },
  quickIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    backgroundColor: COLORS.greenSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  quickTitle: { color: COLORS.text, fontWeight: "800", fontSize: 13 },
  quickSubtitle: { color: COLORS.muted, fontSize: 11, flex: 1 },
  bottomNav: {
    height: 71,
    backgroundColor: "#0D110F",
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    flexDirection: "row",
    justifyContent: "space-around",
    paddingTop: 10,
  },
  navItem: { width: 74, alignItems: "center", gap: 4 },
  navLabel: { color: COLORS.muted, fontSize: 10, fontWeight: "700" },
  navLabelActive: { color: COLORS.green },
  navIndicator: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.green,
    marginTop: 1,
  },
  header: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 5,
  },
  headerTitleRow: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1 },
  backButton: {
    width: 38,
    height: 38,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
  },
  screenTitle: { color: COLORS.text, fontSize: 24, fontWeight: "800", letterSpacing: -0.5 },
  screenSubtitle: { color: COLORS.muted, fontSize: 12, marginTop: 3 },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: COLORS.green,
    marginTop: 13,
  },
  amountCard: { alignItems: "center", paddingVertical: 28, gap: 10 },
  amountHuge: { color: COLORS.text, fontSize: 45, fontWeight: "900", letterSpacing: -1.5 },
  amountMeta: { flexDirection: "row", alignItems: "center", gap: 6 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.green },
  amountMetaText: { color: COLORS.muted, fontSize: 12 },
  paymentStack: { gap: 10 },
  paymentOption: {
    minHeight: 80,
    borderRadius: 19,
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  paymentDisabled: { opacity: 0.65 },
  paymentIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  paymentIconGreen: { backgroundColor: COLORS.greenSoft },
  paymentCopy: { flex: 1, gap: 3 },
  paymentTitle: { color: COLORS.text, fontSize: 14, fontWeight: "800" },
  paymentSubtitle: { color: COLORS.muted, fontSize: 11 },
  paymentTitleDisabled: { color: "#B5BDB7", fontSize: 14, fontWeight: "800" },
  paymentSubtitleDisabled: { color: "#727A73", fontSize: 11 },
  comingSoon: {
    alignSelf: "flex-start",
    borderRadius: 5,
    backgroundColor: "#2D3225",
    paddingHorizontal: 6,
    paddingVertical: 3,
    marginTop: 3,
  },
  comingSoonText: { color: COLORS.yellow, fontSize: 9, fontWeight: "900", letterSpacing: 0.7 },
  secureNote: { flexDirection: "row", gap: 9, alignItems: "center", paddingVertical: 13 },
  secureText: { color: COLORS.muted, fontSize: 12, flex: 1 },
  pixStatus: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: COLORS.greenSoft,
  },
  pixStatusText: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  qrCard: { alignItems: "center", paddingVertical: 22, gap: 10 },
  qrFrame: { padding: 13, borderRadius: 18, backgroundColor: "#FFFFFF" },
  qrGrid: { gap: 0 },
  pixAmount: { color: COLORS.text, fontSize: 27, fontWeight: "900", marginTop: 3 },
  pixMerchant: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  pixHint: { color: COLORS.muted, fontSize: 11, textAlign: "center" },
  orderIdText: { color: COLORS.muted, fontSize: 10, opacity: 0.75 },
  pixCodeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 1,
  },
  pixCodeLabel: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  copyButton: { flexDirection: "row", alignItems: "center", gap: 5, padding: 5 },
  copyText: { color: COLORS.green, fontSize: 12, fontWeight: "800" },
  pixPayload: {
    color: COLORS.muted,
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    padding: 12,
    fontSize: 10,
    lineHeight: 16,
  },
  cashRideCard: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  cashRideAmount: { color: COLORS.text, fontSize: 26, fontWeight: "900", marginTop: 6 },
  fieldLabel: { color: COLORS.text, fontSize: 14, fontWeight: "800", marginTop: 2 },
  inputShell: {
    height: 64,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.greenLine,
    backgroundColor: COLORS.panel,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    gap: 10,
  },
  inputPrefix: { color: COLORS.muted, fontSize: 18, fontWeight: "700" },
  moneyInput: { color: COLORS.text, fontSize: 28, fontWeight: "900", flex: 1, padding: 0 },
  quickCashRow: { flexDirection: "row", gap: 8 },
  cashChip: {
    flex: 1,
    alignItems: "center",
    borderRadius: 11,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 10,
    backgroundColor: COLORS.panel,
  },
  cashChipActive: { borderColor: COLORS.green, backgroundColor: COLORS.greenSoft },
  cashChipText: { color: COLORS.muted, fontSize: 11, fontWeight: "700" },
  cashChipTextActive: { color: COLORS.green },
  changeCard: {
    alignItems: "center",
    gap: 8,
    paddingVertical: 25,
    borderColor: COLORS.greenLine,
    backgroundColor: COLORS.greenSoft,
  },
  changeValue: { color: COLORS.green, fontSize: 42, fontWeight: "900", letterSpacing: -1 },
  changeMeta: {
    width: "100%",
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#255A36",
    paddingTop: 12,
  },
  changeMetaText: { color: "#9AC5A5", fontSize: 11 },
  centerHint: { color: COLORS.muted, textAlign: "center", fontSize: 11 },
  errorText: { color: COLORS.red, fontSize: 12, textAlign: "center", fontWeight: "600" },
  bannerText: { fontSize: 12, fontWeight: "700", lineHeight: 18 },
  successCircle: {
    alignSelf: "center",
    width: 66,
    height: 66,
    borderRadius: 33,
    backgroundColor: COLORS.green,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 3,
  },
  receiptTitle: {
    color: COLORS.text,
    textAlign: "center",
    fontSize: 27,
    fontWeight: "900",
    marginTop: -4,
  },
  receiptSubtitle: {
    color: COLORS.muted,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
    marginTop: -7,
    marginHorizontal: 24,
  },
  receiptCard: { gap: 16, marginTop: 6 },
  receiptAmountBlock: { alignItems: "center", gap: 7, paddingVertical: 5 },
  receiptAmount: { color: COLORS.green, fontSize: 35, fontWeight: "900" },
  receiptLine: { height: 1, backgroundColor: COLORS.border },
  receiptRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  receiptKey: { color: COLORS.muted, fontSize: 12, flex: 1 },
  receiptValueLine: { flexDirection: "row", alignItems: "center", gap: 5 },
  receiptValue: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
    maxWidth: "62%",
  },
  goalHero: { gap: 12, paddingVertical: 23 },
  goalValue: { color: COLORS.green, fontSize: 42, fontWeight: "900", letterSpacing: -1 },
  goalTarget: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  goalTargetLabel: { color: COLORS.muted, fontSize: 12 },
  goalTargetValue: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  progressTrack: {
    flex: 1,
    height: 14,
    borderRadius: 10,
    backgroundColor: "#26372C",
    overflow: "hidden",
  },
  progressFill: { height: 14, borderRadius: 10, backgroundColor: COLORS.green },
  progressPercentLabel: {
    color: COLORS.green,
    fontSize: 13,
    fontWeight: "900",
    minWidth: 38,
    textAlign: "right",
  },
  goalHint: { color: COLORS.muted, fontSize: 12 },
  statsGrid: { flexDirection: "row", gap: 10 },
  smallStat: { flex: 1, gap: 5, paddingVertical: 15 },
  smallStatValue: { color: COLORS.text, fontSize: 21, fontWeight: "900" },
  smallStatHint: { color: COLORS.green, fontSize: 10, fontWeight: "700" },
  splitTotal: { alignItems: "center", gap: 7, paddingVertical: 23 },
  splitTotalValue: { color: COLORS.text, fontSize: 39, fontWeight: "900" },
  splitRule: { flexDirection: "row", gap: 6, alignItems: "center" },
  splitRuleText: { color: COLORS.muted, fontSize: 11 },
  splitCards: { gap: 10 },
  passengerCard: { gap: 12 },
  passengerTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  passengerNumber: {
    width: 31,
    height: 31,
    borderRadius: 10,
    backgroundColor: COLORS.greenSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  passengerNumberText: { color: COLORS.green, fontSize: 11, fontWeight: "900" },
  passengerTitle: { color: COLORS.muted, fontSize: 12 },
  passengerAmount: { color: COLORS.text, fontSize: 27, fontWeight: "900", marginTop: -6 },
  historySummary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: COLORS.greenSoft,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: COLORS.greenLine,
    padding: 17,
  },
  historyTotal: { color: COLORS.green, fontSize: 30, fontWeight: "900", marginTop: 4 },
  historyList: { gap: 8 },
  historyRow: {
    minHeight: 69,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  historyAppIcon: {
    width: 37,
    height: 37,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  historyAppDot: { width: 11, height: 11, borderRadius: 6 },
  historyAppCopy: { flex: 1, gap: 3 },
  historyAppName: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  historyAppRides: { color: COLORS.muted, fontSize: 10 },
  historyAppValue: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "900",
    textAlign: "right",
    minWidth: 84,
  },
  mpCard: { gap: 15 },
  mpBrand: { flexDirection: "row", alignItems: "center", gap: 11 },
  mpLogo: {
    width: 40,
    height: 40,
    borderRadius: 13,
    backgroundColor: "#2E66F6",
    alignItems: "center",
    justifyContent: "center",
  },
  mpLogoText: { color: "#FFFFFF", fontSize: 21, fontWeight: "900" },
  mpTitle: { color: COLORS.text, fontSize: 15, fontWeight: "800" },
  mpSubtitle: { color: COLORS.muted, fontSize: 11, marginTop: 3 },
  connectedBadge: {
    alignSelf: "flex-start",
    borderRadius: 15,
    paddingHorizontal: 9,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#24251F",
  },
  connectedBadgeOn: { backgroundColor: COLORS.greenSoft },
  connectedDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.yellow },
  connectedDotOn: { backgroundColor: COLORS.green },
  connectedText: { color: COLORS.yellow, fontSize: 10, fontWeight: "800" },
  connectedTextOn: { color: COLORS.green },
  appsSettings: { paddingVertical: 5 },
  appSettingRow: {
    minHeight: 49,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  appSettingName: { color: COLORS.text, fontSize: 13, fontWeight: "700", flex: 1 },
  settingDot: { width: 9, height: 9, borderRadius: 5 },
  toggle: {
    width: 42,
    height: 25,
    borderRadius: 13,
    backgroundColor: "#303832",
    padding: 3,
    justifyContent: "center",
  },
  toggleOn: { backgroundColor: COLORS.green },
  toggleThumb: {
    width: 19,
    height: 19,
    borderRadius: 10,
    backgroundColor: "#AAB5AD",
    alignSelf: "flex-start",
  },
  toggleThumbOn: { backgroundColor: COLORS.ink, alignSelf: "flex-end" },
  settingsNote: { flexDirection: "row", gap: 8, alignItems: "flex-start", paddingVertical: 13 },
  settingsNoteText: { color: COLORS.muted, fontSize: 11, lineHeight: 16, flex: 1 },
  accessibilitySetting: {
    minHeight: 72,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: COLORS.greenLine,
    backgroundColor: COLORS.greenSoft,
    padding: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  accessibilitySettingIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "#1B4428",
    alignItems: "center",
    justifyContent: "center",
  },
  accessibilitySettingCopy: { flex: 1, gap: 4 },
  accessibilitySettingTitle: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  accessibilitySettingSubtitle: { color: "#9AC5A5", fontSize: 11 },
  accessibilityHero: { alignItems: "center", gap: 10, paddingVertical: 6 },
  accessibilityIcon: {
    width: 64,
    height: 64,
    borderRadius: 21,
    backgroundColor: COLORS.greenSoft,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: COLORS.greenLine,
  },
  accessibilityTitle: { color: COLORS.text, fontSize: 22, fontWeight: "900", textAlign: "center" },
  accessibilityIntro: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
    maxWidth: 330,
  },
  accessibilityCard: { gap: 12 },
  accessibilityCardTitle: { color: COLORS.text, fontSize: 14, fontWeight: "800" },
  accessibilityBullet: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  accessibilityBulletText: { color: COLORS.muted, fontSize: 12, lineHeight: 18, flex: 1 },
  accessibilityBody: { color: COLORS.muted, fontSize: 12, lineHeight: 19 },
  diagRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  diagDetail: { marginTop: 6 },
  diagLabel: { flex: 1, color: COLORS.muted, fontSize: 12 },
  diagValue: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
    flexShrink: 1,
    maxWidth: "55%",
  },
  consentRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 2 },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: COLORS.greenLine,
    backgroundColor: COLORS.panel,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxChecked: { backgroundColor: COLORS.green, borderColor: COLORS.green },
  consentText: { color: COLORS.text, fontSize: 12, lineHeight: 18, flex: 1 },
  feeNoticePill: {
    backgroundColor: COLORS.greenSoft,
    borderWidth: 1,
    borderColor: COLORS.greenLine,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginTop: 4,
  },
  feeNoticeText: {
    color: "#B8DEC2",
    fontSize: 11,
    fontWeight: "700",
    textAlign: "center",
  },
  passengerFeeHint: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: "600",
    marginTop: -6,
  },
  textField: {
    height: 48,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panelElevated,
    color: COLORS.text,
    fontSize: 14,
    paddingHorizontal: 14,
  },
  splashContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 18,
    padding: 24,
  },
  authGateContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 28,
    gap: 20,
  },
  authHero: {
    alignItems: "center",
    gap: 8,
  },
  authLogo: {
    width: 84,
    height: 84,
    borderRadius: 22,
  },
  authBrand: {
    color: COLORS.text,
    fontSize: 28,
    fontWeight: "900",
    letterSpacing: -0.6,
  },
  authSubtitle: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    maxWidth: 300,
  },
  authDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  authDividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: COLORS.border,
  },
  authDividerText: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: "700",
  },
  accessibilityWarning: {
    borderColor: COLORS.yellow,
    backgroundColor: "#2A2410",
    alignItems: "center",
  },
  accessibilityWarningTitle: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  accessibilityWarningText: { color: "#E8D9A6", fontSize: 12, lineHeight: 17, flex: 1 },
  accessibilityWarningLink: {
    color: COLORS.yellow,
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 17,
    textDecorationLine: "underline",
  },
  accessibilityWarningButton: {
    borderRadius: 12,
    backgroundColor: COLORS.yellow,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  accessibilityWarningButtonText: { color: COLORS.ink, fontSize: 12, fontWeight: "900" },
  accessibilityStatusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
});
