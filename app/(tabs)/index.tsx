import QRCode from "qrcode";
import { Ionicons } from "@expo/vector-icons";
import { useEffect, useMemo, useState } from "react";
import {
  Linking,
  Image,
  Platform,
  Pressable,
  ScrollView,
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
import * as IntentLauncher from "expo-intent-launcher";

type IconName = keyof typeof Ionicons.glyphMap;
type ScreenName = "home" | "receive" | "pix" | "cash" | "receipt" | "goal" | "split" | "history" | "settings" | "accessibility";
type PaymentMethod = "Pix" | "Dinheiro";
type Charge = { id: string; amount: number; method: PaymentMethod; appName: string | null; date: string };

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

let rideAmount = 0;
let activeSourcePackage: string | null = null;
const driverName = "Thiago Morais";

const money = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);

const parseMoney = (value: string) => {
  const parsed = Number(value.replace(/[^0-9,]/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
};

const appCatalog = [
  { name: "99", color: COLORS.yellow },
  { name: "RapidoCar", color: COLORS.blue },
  { name: "LOG Urbano", color: COLORS.orange },
  { name: "MooveCar", color: COLORS.purple },
  { name: "Urbano Norte", color: COLORS.green },
  { name: "Te Levo", color: COLORS.cyan },
  { name: "Particular", color: COLORS.red },
];

const getAppNameFromSource = (sourcePackage: string | null) => {
  if (!sourcePackage) return null;
  const source = sourcePackage.toLowerCase();
  if (source.includes("99")) return "99";
  if (source.includes("rapido")) return "RapidoCar";
  if (source.includes("log")) return "LOG Urbano";
  if (source.includes("moove")) return "MooveCar";
  if (source.includes("norte")) return "Urbano Norte";
  if (source.includes("televo")) return "Te Levo";
  if (source.includes("particular")) return "Particular";
  return null;
};

const buildPixPayload = (amount: number) => amount > 0 ? `00020126580014br.gov.bcb.pix5204000053039865405${amount.toFixed(2)}5802BR6009RAPIDO CASH6304` : "";
const formatReceiptDate = (isoDate: string) => new Date(isoDate).toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" });

const Toggle = ({ value, onPress }: { value: boolean; onPress: () => void }) => (
  <Pressable accessibilityRole="switch" accessibilityState={{ checked: value }} onPress={onPress} style={[styles.toggle, value && styles.toggleOn]}>
    <View style={[styles.toggleThumb, value && styles.toggleThumbOn]} />
  </Pressable>
);

const Icon = ({ name, size = 20, color = COLORS.text }: { name: IconName; size?: number; color?: string }) => (
  <Ionicons color={color} name={name} size={size} />
);

const Brand = () => (
  <View style={styles.brandRow}>
    <Image source={require("../../assets/images/rapidocash-logo.png")} style={styles.brandMark} />
    <View>
      <Text style={styles.brandName}>Rápido Cash</Text>
      <Text style={styles.brandCaption}>caixa de bordo</Text>
    </View>
  </View>
);

const Header = ({ title, subtitle, onBack }: { title: string; subtitle?: string; onBack?: () => void }) => (
  <View style={styles.header}>
    <View style={styles.headerTitleRow}>
      {onBack ? (
        <Pressable accessibilityLabel="Voltar" onPress={onBack} style={styles.backButton}>
          <Icon name="arrow-back" size={21} />
        </Pressable>
      ) : null}
      <View>
        <Text style={styles.screenTitle}>{title}</Text>
        {subtitle ? <Text style={styles.screenSubtitle}>{subtitle}</Text> : null}
      </View>
    </View>
    {!onBack ? <View style={styles.statusDot} /> : null}
  </View>
);

const Button = ({ label, onPress, icon, variant = "primary", style, disabled = false }: { label: string; onPress: () => void; icon?: IconName; variant?: "primary" | "secondary" | "ghost"; style?: StyleProp<ViewStyle>; disabled?: boolean }) => (
  <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, variant === "secondary" && styles.buttonSecondary, variant === "ghost" && styles.buttonGhost, disabled && styles.buttonDisabled, pressed && !disabled && styles.pressed, style]}>
    {icon ? <Icon name={icon} size={19} color={variant === "primary" ? COLORS.ink : COLORS.text} /> : null}
    <Text style={[styles.buttonText, variant !== "primary" && styles.buttonTextSecondary, disabled && styles.buttonTextDisabled]}>{label}</Text>
  </Pressable>
);

const Card = ({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) => <View style={[styles.card, style]}>{children}</View>;

const Chip = ({ label, color = COLORS.green, dark = false }: { label: string; color?: string; dark?: boolean }) => (
  <View style={[styles.chip, { backgroundColor: dark ? COLORS.panelElevated : `${color}1E` }]}>
    <View style={[styles.chipDot, { backgroundColor: color }]} />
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
      return Array.from({ length: 29 }, (_, row) => Array.from({ length: 29 }, (_, col) => (row * 7 + col * 11) % 5 < 2));
    }
  }, [value]);

  return (
    <View style={styles.qrFrame}>
      <View style={styles.qrGrid}>
        {matrix.map((row, rowIndex) => (
          <View key={`row-${rowIndex}`} style={styles.qrRow}>
            {row.map((filled, colIndex) => <View key={`cell-${rowIndex}-${colIndex}`} style={[styles.qrCell, filled ? styles.qrCellFilled : null]} />)}
          </View>
        ))}
      </View>
    </View>
  );
};

const Metric = ({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) => (
  <View style={styles.metric}>
    <Text style={styles.metricLabel}>{label}</Text>
    <Text style={[styles.metricValue, accent && styles.metricValueAccent]}>{value}</Text>
  </View>
);

const BottomNav = ({ screen, onChange }: { screen: ScreenName; onChange: (screen: ScreenName) => void }) => {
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

const HomeDashboard = ({ go, total, rides, lastCharge, currentRideReady }: { go: (screen: ScreenName) => void; total: number; rides: number; lastCharge: Charge | null; currentRideReady: boolean }) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <View style={styles.topBar}>
      <Brand />
      <Pressable accessibilityLabel="Notificações" style={styles.circleButton}><Icon name="notifications-outline" size={20} color={COLORS.muted} /></Pressable>
    </View>
    <View style={styles.greetingBlock}>
      <Text style={styles.eyebrow}>CAIXA DO RÁPIDO CASH</Text>
      <Text style={styles.greeting}>Bom dia, Thiago.</Text>
      <Text style={styles.helper}>{currentRideReady ? "Uma corrida finalizada está pronta para cobrança." : "Finalize uma corrida para começar uma cobrança."}</Text>
    </View>
    <Card style={styles.balanceCard}>
      <View style={styles.balanceTop}><Text style={styles.cardKicker}>SALDO DE HOJE</Text>{total > 0 ? <Chip label="Recebido" color={COLORS.green} /> : <Chip label="Sem recebimentos" dark />}</View>
      <Text style={styles.balanceValue}>{money(total)}</Text>
      <View style={styles.balanceTrend}><Icon name={total > 0 ? "checkmark-circle-outline" : "time-outline"} size={16} color={total > 0 ? COLORS.green : COLORS.muted} /><Text style={[styles.balanceTrendText, total === 0 && { color: COLORS.muted }]}>{total > 0 ? "Soma de cobranças recebidas" : "Nenhuma cobrança recebida hoje"}</Text></View>
      <View style={styles.metricsRow}><Metric label="Corridas" value={String(rides)} /><Metric label="Ticket médio" value={money(rides ? total / rides : 0)} /></View>
    </Card>
    <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Última corrida</Text><Pressable onPress={() => go("history")}><Text style={styles.sectionAction}>Ver histórico</Text></Pressable></View>
    {lastCharge ? <Card style={styles.lastRideCard}>
      <View style={styles.rideTop}><View style={styles.rideApp}><View style={[styles.appDot, { backgroundColor: COLORS.green }]} /><Text style={styles.rideAppName}>{lastCharge.appName ?? "Origem não identificada"}</Text></View><Text style={styles.rideTime}>{new Date(lastCharge.date).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</Text></View>
      <View style={styles.rideMain}><View><Text style={styles.rideLabel}>Cobrança recebida</Text><Text style={styles.rideRoute}>{lastCharge.method} • registrada no Rápido Cash</Text></View><Text style={styles.rideAmount}>{money(lastCharge.amount)}</Text></View>
      <View style={styles.rideDivider} />
      <Button label="Nova cobrança" icon="arrow-forward" onPress={() => currentRideReady && go("receive")} disabled={!currentRideReady} />
    </Card> : <Card style={styles.emptyCard}><Icon name="receipt-outline" size={23} color={COLORS.muted} /><Text style={styles.emptyTitle}>Nenhuma cobrança recebida</Text><Text style={styles.emptySubtitle}>As corridas pagas pelo Rápido Cash aparecerão aqui.</Text><Button label={currentRideReady ? "Receber agora" : "Aguardando corrida finalizada"} icon={currentRideReady ? "arrow-forward" : "time-outline"} onPress={() => currentRideReady && go("receive")} disabled={!currentRideReady} /></Card>}
    <View style={styles.quickGrid}>
      <Pressable onPress={() => go("goal")} style={styles.quickCard}><View style={styles.quickIcon}><Icon name="flag-outline" size={19} color={COLORS.green} /></View><Text style={styles.quickTitle}>Meta do dia</Text><Text style={styles.quickSubtitle}>Sem meta definida</Text><Icon name="chevron-forward" size={18} color={COLORS.muted} /></Pressable>
      <Pressable onPress={() => go("split")} style={styles.quickCard}><View style={[styles.quickIcon, { backgroundColor: "#1B2029" }]}><Icon name="people-outline" size={19} color={COLORS.blue} /></View><Text style={styles.quickTitle}>Dividir cobrança</Text><Text style={styles.quickSubtitle}>Dois passageiros</Text><Icon name="chevron-forward" size={18} color={COLORS.muted} /></Pressable>
    </View>
  </ScrollView>
);

const ReceiveScreen = ({ go }: { go: (screen: ScreenName) => void }) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header title="Receber corrida" subtitle="Escolha como o passageiro vai pagar" onBack={() => go("home")} />
    <Card style={styles.amountCard}><Text style={styles.cardKicker}>VALOR A RECEBER</Text><Text style={styles.amountHuge}>{money(rideAmount)}</Text><View style={styles.amountMeta}><View style={styles.liveDot} /><Text style={styles.amountMetaText}>{getAppNameFromSource(activeSourcePackage) ?? "Origem não identificada"} • agora</Text></View></Card>
    <Text style={styles.sectionTitle}>Forma de pagamento</Text>
    <View style={styles.paymentStack}>
      <Pressable onPress={() => go("pix")} style={({ pressed }) => [styles.paymentOption, pressed && styles.pressed]}><View style={[styles.paymentIcon, styles.paymentIconGreen]}><Icon name="qr-code-outline" size={23} color={COLORS.green} /></View><View style={styles.paymentCopy}><Text style={styles.paymentTitle}>Pix com QR Code</Text><Text style={styles.paymentSubtitle}>Leitura rápida pelo passageiro</Text></View><Icon name="chevron-forward" size={20} color={COLORS.muted} /></Pressable>
      <View style={[styles.paymentOption, styles.paymentDisabled]}><View style={[styles.paymentIcon, { backgroundColor: "#23251E" }]}><Icon name="card-outline" size={23} color="#777D70" /></View><View style={styles.paymentCopy}><Text style={styles.paymentTitleDisabled}>Cartão por aproximação</Text><Text style={styles.paymentSubtitleDisabled}>Disponível em breve</Text><View style={styles.comingSoon}><Text style={styles.comingSoonText}>EM BREVE</Text></View></View><Icon name="lock-closed-outline" size={18} color="#6B736C" /></View>
      <Pressable onPress={() => go("cash")} style={({ pressed }) => [styles.paymentOption, pressed && styles.pressed]}><View style={[styles.paymentIcon, { backgroundColor: "#202A22" }]}><Icon name="cash-outline" size={23} color={COLORS.green} /></View><View style={styles.paymentCopy}><Text style={styles.paymentTitle}>Dinheiro</Text><Text style={styles.paymentSubtitle}>Calcule o troco automaticamente</Text></View><Icon name="chevron-forward" size={20} color={COLORS.muted} /></Pressable>
    </View>
    <Card style={styles.secureNote}><Icon name="shield-checkmark-outline" size={18} color={COLORS.green} /><Text style={styles.secureText}>O valor fica registrado no Rápido Cash.</Text></Card>
  </ScrollView>
);

const PixScreen = ({ go, onPaid }: { go: (screen: ScreenName) => void; onPaid: () => void }) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header title="Pix com QR Code" subtitle="Mostre para o passageiro escanear" onBack={() => go("receive")} />
    <View style={styles.pixStatus}><View style={styles.liveDot} /><Text style={styles.pixStatusText}>QR Code pronto para leitura</Text></View>
    <Card style={styles.qrCard}><QRCodeView value={buildPixPayload(rideAmount)} /><Text style={styles.pixAmount}>{money(rideAmount)}</Text><Text style={styles.pixMerchant}>Rápido Cash • Mercado Pago</Text><Text style={styles.pixHint}>O QR Code já está vinculado ao valor desta corrida.</Text></Card>
    <View style={styles.pixCodeRow}><Text style={styles.pixCodeLabel}>Código Pix</Text><Pressable onPress={() => undefined} style={styles.copyButton}><Icon name="copy-outline" size={15} color={COLORS.green} /><Text style={styles.copyText}>Copiar</Text></Pressable></View>
    <Text numberOfLines={2} style={styles.pixPayload}>{buildPixPayload(rideAmount).slice(0, 64)}…</Text>
    <Button label="Pagamento recebido" icon="checkmark-circle-outline" onPress={() => { onPaid(); go("receipt"); }} disabled={rideAmount <= 0} />
    <Button label="Escolher outra forma" variant="ghost" onPress={() => go("receive")} />
  </ScrollView>
);

const CashScreen = ({ go, onPaid }: { go: (screen: ScreenName) => void; onPaid: () => void }) => {
  const [given, setGiven] = useState("");
  const givenValue = parseMoney(given);
  const change = Math.max(0, givenValue - rideAmount);
  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Dinheiro" subtitle="Calcule o troco antes de concluir" onBack={() => go("receive")} />
      <Card style={styles.cashRideCard}><View><Text style={styles.cardKicker}>VALOR DA CORRIDA</Text><Text style={styles.cashRideAmount}>{money(rideAmount)}</Text></View><Chip label="Dinheiro" color={COLORS.green} /></Card>
      <Text style={styles.fieldLabel}>Valor dado pelo passageiro</Text>
      <View style={styles.inputShell}><Text style={styles.inputPrefix}>R$</Text><TextInput accessibilityLabel="Valor dado pelo passageiro" keyboardType="decimal-pad" value={given} onChangeText={setGiven} style={styles.moneyInput} placeholder="0,00" placeholderTextColor={COLORS.muted} /></View>
      <View style={styles.quickCashRow}>{["50,00", "60,00", "100,00"].map((value) => <Pressable key={value} onPress={() => setGiven(value)} style={[styles.cashChip, given === value && styles.cashChipActive]}><Text style={[styles.cashChipText, given === value && styles.cashChipTextActive]}>R$ {value}</Text></Pressable>)}</View>
      <Card style={styles.changeCard}><Text style={styles.cardKicker}>TROCO PARA DEVOLVER</Text><Text style={styles.changeValue}>{money(change)}</Text><View style={styles.changeMeta}><Text style={styles.changeMetaText}>Recebido {money(givenValue)}</Text><Text style={styles.changeMetaText}>Corrida {money(rideAmount)}</Text></View></Card>
      <Button label="Confirmar dinheiro" icon="checkmark" onPress={() => { onPaid(); go("receipt"); }} disabled={rideAmount <= 0 || givenValue < rideAmount} />
      <Text style={styles.centerHint}>Confira o valor antes de entregar o troco.</Text>
    </ScrollView>
  );
};

const ReceiptScreen = ({ go, paymentMethod }: { go: (screen: ScreenName) => void; paymentMethod: PaymentMethod }) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header title="Recibo" subtitle="Corrida registrada com sucesso" onBack={() => go("home")} />
    <View style={styles.successCircle}><Icon name="checkmark" size={30} color={COLORS.ink} /></View>
    <Text style={styles.receiptTitle}>Tudo certo.</Text><Text style={styles.receiptSubtitle}>O pagamento foi adicionado ao seu saldo de hoje.</Text>
    <Card style={styles.receiptCard}><View style={styles.receiptAmountBlock}><Text style={styles.cardKicker}>VALOR RECEBIDO</Text><Text style={styles.receiptAmount}>{money(rideAmount)}</Text></View><View style={styles.receiptLine} /><View style={styles.receiptRow}><Text style={styles.receiptKey}>Forma de pagamento</Text><View style={styles.receiptValueLine}><Icon name={paymentMethod === "Pix" ? "qr-code-outline" : "cash-outline"} size={16} color={COLORS.green} /><Text style={styles.receiptValue}>{paymentMethod}</Text></View></View><View style={styles.receiptRow}><Text style={styles.receiptKey}>Data</Text><Text style={styles.receiptValue}>{formatReceiptDate(new Date().toISOString())}</Text></View><View style={styles.receiptRow}><Text style={styles.receiptKey}>Motorista</Text><Text style={styles.receiptValue}>{driverName}</Text></View></Card>
    <Button label="Enviar no WhatsApp" icon="logo-whatsapp" onPress={() => undefined} />
    <Button label="Voltar ao início" variant="ghost" onPress={() => go("home")} />
  </ScrollView>
);

const GoalScreen = ({ go, total, rides }: { go: (screen: ScreenName) => void; total: number; rides: number }) => {
  const progress = 0;
  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Meta do dia" subtitle="Acompanhe seu ritmo até o fim do turno" />
      <Card style={styles.goalHero}><Text style={styles.cardKicker}>VALOR FEITO</Text><Text style={styles.goalValue}>{money(total)}</Text><View style={styles.goalTarget}><Text style={styles.goalTargetLabel}>Meta de hoje</Text><Text style={styles.goalTargetValue}>Não definida</Text></View><View style={styles.progressLine}><View style={[styles.progressFill, { width: `${progress}%` }]} /><Text style={styles.progressPercent}>{progress}%</Text></View><Text style={styles.goalHint}>Defina uma meta para acompanhar seu progresso.</Text></Card>
      <View style={styles.statsGrid}><Card style={styles.smallStat}><Text style={styles.metricLabel}>Corridas</Text><Text style={styles.smallStatValue}>{rides}</Text><Text style={styles.smallStatHint}>registradas hoje</Text></Card><Card style={styles.smallStat}><Text style={styles.metricLabel}>Média por corrida</Text><Text style={styles.smallStatValue}>{money(rides ? total / rides : 0)}</Text><Text style={styles.smallStatHint}>com base em recebimentos</Text></Card></View>
      <Card style={styles.planCard}><View style={styles.planIcon}><Icon name="information-circle-outline" size={19} color={COLORS.green} /></View><View style={styles.planCopy}><Text style={styles.planTitle}>Nenhum planejamento ainda</Text><Text style={styles.planSubtitle}>As cobranças reais serão contabilizadas aqui.</Text></View></Card>
      <Button label="Receber uma corrida" icon="arrow-forward" onPress={() => go("receive")} disabled={rideAmount <= 0} />
    </ScrollView>
  );
};

const SplitScreen = ({ go }: { go: (screen: ScreenName) => void }) => (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header title="Cobrança dividida" subtitle="Duas pessoas, dois Pix separados" onBack={() => go("home")} />
    <Card style={styles.splitTotal}><Text style={styles.cardKicker}>TOTAL DA CORRIDA</Text><Text style={styles.splitTotalValue}>{money(rideAmount)}</Text><View style={styles.splitRule}><Icon name="people-outline" size={16} color={COLORS.green} /><Text style={styles.splitRuleText}>Dividido igualmente entre 2 passageiros</Text></View></Card>
    <View style={styles.splitCards}><Card style={styles.passengerCard}><View style={styles.passengerTop}><View style={styles.passengerNumber}><Text style={styles.passengerNumberText}>01</Text></View><Chip label="Pix separado" color={COLORS.green} /></View><Text style={styles.passengerTitle}>Passageiro 1</Text><Text style={styles.passengerAmount}>{money(rideAmount / 2)}</Text><Button label="Gerar Pix" icon="qr-code-outline" onPress={() => go("pix")} /></Card><Card style={styles.passengerCard}><View style={styles.passengerTop}><View style={[styles.passengerNumber, { backgroundColor: "#1A2430" }]}><Text style={[styles.passengerNumberText, { color: COLORS.blue }]}>02</Text></View><Chip label="Pix separado" color={COLORS.blue} /></View><Text style={styles.passengerTitle}>Passageiro 2</Text><Text style={styles.passengerAmount}>{money(rideAmount / 2)}</Text><Button label="Gerar Pix" icon="qr-code-outline" variant="secondary" onPress={() => go("pix")} /></Card></View>
    <Card style={styles.secureNote}><Icon name="information-circle-outline" size={18} color={COLORS.green} /><Text style={styles.secureText}>Cada QR Code fica vinculado à metade da corrida.</Text></Card>
  </ScrollView>
);

const HistoryScreen = ({ charges, workApps }: { charges: Charge[]; workApps: Record<string, boolean> }) => {
  const visibleCharges = charges.filter((charge) => !charge.appName || workApps[charge.appName]);
  const byApp = appCatalog.map((app) => ({ ...app, rides: visibleCharges.filter((charge) => charge.appName === app.name).length, value: visibleCharges.filter((charge) => charge.appName === app.name).reduce((sum, charge) => sum + charge.amount, 0) })).filter((app) => app.rides > 0);
  const total = visibleCharges.reduce((sum, charge) => sum + charge.amount, 0);
  return (
  <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
    <Header title="Histórico" subtitle="Resumo por aplicativo" />
    <View style={styles.historySummary}><View><Text style={styles.cardKicker}>TOTAL DO DIA</Text><Text style={styles.historyTotal}>{money(total)}</Text></View><Chip label={`${visibleCharges.length} ${visibleCharges.length === 1 ? "corrida" : "corridas"}`} color={COLORS.green} /></View>
    <Text style={styles.sectionTitle}>Cobranças reais</Text>
    {byApp.length ? <View style={styles.historyList}>{byApp.map((app) => <Card key={app.name} style={styles.historyRow}><View style={[styles.historyAppIcon, { backgroundColor: `${app.color}22` }]}><View style={[styles.historyAppDot, { backgroundColor: app.color }]} /></View><View style={styles.historyAppCopy}><Text style={styles.historyAppName}>{app.name}</Text><Text style={styles.historyAppRides}>{app.rides} {app.rides === 1 ? "corrida" : "corridas"}</Text></View><Text style={styles.historyAppValue}>{money(app.value)}</Text><Icon name="chevron-forward" size={18} color={COLORS.muted} /></Card>)}</View> : <Card style={styles.card}><Icon name="time-outline" size={23} color={COLORS.muted} /><Text style={styles.emptyTitle}>Histórico vazio</Text><Text style={styles.emptySubtitle}>As cobranças reais dos aplicativos habilitados aparecerão aqui.</Text></Card>}
  </ScrollView>
  );
};

const AccessibilityScreen = ({ go }: { go: (screen: ScreenName) => void }) => {
  const [consented, setConsented] = useState(false);
  const openAccessibilitySettings = async () => {
    if (Platform.OS === "android") {
      await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.ACCESSIBILITY_SETTINGS);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Leitura automática" subtitle="Ative somente se quiser usar esse recurso" onBack={() => go("settings")} />
      <View style={styles.accessibilityHero}><View style={styles.accessibilityIcon}><Icon name="eye-outline" size={28} color={COLORS.green} /></View><Text style={styles.accessibilityTitle}>Permissão de acessibilidade</Text><Text style={styles.accessibilityIntro}>O Rápido Cash pode ler apenas o valor final exibido no aplicativo de motorista que você escolher, depois que você autorizar o serviço no Android.</Text></View>
      <Card style={styles.accessibilityCard}><Text style={styles.accessibilityCardTitle}>O que será lido</Text><View style={styles.accessibilityBullet}><Icon name="checkmark-circle-outline" size={17} color={COLORS.green} /><Text style={styles.accessibilityBulletText}>Somente o texto do valor final da corrida.</Text></View><View style={styles.accessibilityBullet}><Icon name="checkmark-circle-outline" size={17} color={COLORS.green} /><Text style={styles.accessibilityBulletText}>Apenas para preencher a cobrança Pix automaticamente.</Text></View><View style={styles.accessibilityBullet}><Icon name="close-circle-outline" size={17} color={COLORS.red} /><Text style={styles.accessibilityBulletText}>Não lê mensagens, contatos, localização, senhas ou outros conteúdos.</Text></View></Card>
      <Card style={styles.accessibilityCard}><Text style={styles.accessibilityCardTitle}>Você continua no controle</Text><Text style={styles.accessibilityBody}>O serviço só funciona depois do seu consentimento e da ativação manual nas configurações de Acessibilidade do Android. Para desligar, abra Configurações → Acessibilidade → Rápido Cash e desative o serviço.</Text></Card>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: consented }} onPress={() => setConsented((value) => !value)} style={styles.consentRow}><View style={[styles.checkbox, consented && styles.checkboxChecked]}>{consented ? <Icon name="checkmark" size={15} color={COLORS.ink} /> : null}</View><Text style={styles.consentText}>Li e concordo com essa leitura limitada do valor final da corrida.</Text></Pressable>
      <Button label="Continuar para ativar" icon="settings-outline" onPress={openAccessibilitySettings} disabled={!consented} />
      {Platform.OS !== "android" ? <Text style={styles.centerHint}>A ativação do serviço está disponível somente na build Android.</Text> : null}
    </ScrollView>
  );
};

const SettingsScreen = ({ go, workApps, setWorkApps }: { go: (screen: ScreenName) => void; workApps: Record<string, boolean>; setWorkApps: React.Dispatch<React.SetStateAction<Record<string, boolean>>> }) => {
  return (
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
      <Header title="Ajustes" subtitle="Deixe o Rápido Cash com a sua rotina" />
      <Text style={styles.sectionTitle}>Conta para receber</Text>
      <Card style={styles.mpCard}><View style={styles.mpBrand}><View style={styles.mpLogo}><Text style={styles.mpLogoText}>M</Text></View><View><Text style={styles.mpTitle}>Mercado Pago</Text><Text style={styles.mpSubtitle}>Autorização OAuth necessária para conectar</Text></View></View><View style={styles.connectedBadge}><View style={styles.connectedDot} /><Text style={styles.connectedText}>Não conectada</Text></View><Button label="Iniciar autorização" icon="link-outline" onPress={() => undefined} variant="primary" /></Card>
      <Text style={styles.sectionTitle}>Automação da cobrança</Text>
      <Pressable onPress={() => go("accessibility")} style={({ pressed }) => [styles.accessibilitySetting, pressed && styles.pressed]}><View style={styles.accessibilitySettingIcon}><Icon name="eye-outline" size={21} color={COLORS.green} /></View><View style={styles.accessibilitySettingCopy}><Text style={styles.accessibilitySettingTitle}>Leitura automática da corrida</Text><Text style={styles.accessibilitySettingSubtitle}>Ler o valor final e abrir o Pix sozinho</Text></View><Icon name="chevron-forward" size={19} color={COLORS.muted} /></Pressable>
      <Text style={styles.sectionTitle}>Aplicativos em que trabalho</Text>
      <Card style={styles.appsSettings}>{appCatalog.map((app) => <View key={app.name} style={styles.appSettingRow}><View style={[styles.settingDot, { backgroundColor: app.color }]} /><Text style={styles.appSettingName}>{app.name}</Text><Toggle value={Boolean(workApps[app.name])} onPress={() => setWorkApps((current) => ({ ...current, [app.name]: !current[app.name] }))} /></View>)}</Card>
      <Card style={styles.settingsNote}><Icon name="lock-closed-outline" size={16} color={COLORS.muted} /><Text style={styles.settingsNoteText}>Sua autorização do Mercado Pago é usada somente para gerar cobranças Pix no Rápido Cash.</Text></Card>
    </ScrollView>
  );
};

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [screen, setScreen] = useState<ScreenName>("home");
  const [charges, setCharges] = useState<Charge[]>([]);
  const [workApps, setWorkApps] = useState<Record<string, boolean>>({ 99: false, RapidoCar: false, "LOG Urbano": false, MooveCar: false, "Urbano Norte": false, "Te Levo": false, Particular: false });
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("Pix");
  const [hasUnpaidRide, setHasUnpaidRide] = useState(false);
  const [, refreshAfterCapture] = useState(0);
  useEffect(() => {
    const handleCaptureUrl = (url: string | null | undefined) => {
      if (!url) return;
      try {
        const parsed = new URL(url);
        const amount = Number(parsed.searchParams.get("amount"));
        if (!Number.isFinite(amount) || amount <= 0) return;
        rideAmount = amount;
        activeSourcePackage = parsed.searchParams.get("sourcePackage");
        setHasUnpaidRide(true);
        refreshAfterCapture((value) => value + 1);
        setScreen("receive");
      } catch {
        // Ignore unrelated deep links.
      }
    };
    Linking.getInitialURL().then(handleCaptureUrl).catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => handleCaptureUrl(url));
    return () => subscription.remove();
  }, []);
  const isFlow = !["home", "history", "goal", "settings"].includes(screen);
  const go = (next: ScreenName) => setScreen(next);
  const visibleCharges = charges.filter((charge) => !charge.appName || workApps[charge.appName]);
  const total = visibleCharges.reduce((sum, charge) => sum + charge.amount, 0);
  const registerCharge = (method: PaymentMethod) => {
    setPaymentMethod(method);
    setCharges((current) => [...current, { id: `${Date.now()}`, amount: rideAmount, method, appName: getAppNameFromSource(activeSourcePackage), date: new Date().toISOString() }]);
    setHasUnpaidRide(false);
  };
  const renderScreen = () => {
    switch (screen) {
      case "receive": return <ReceiveScreen go={go} />;
      case "pix": return <PixScreen go={go} onPaid={() => registerCharge("Pix")} />;
      case "cash": return <CashScreen go={go} onPaid={() => registerCharge("Dinheiro")} />;
      case "receipt": return <ReceiptScreen go={go} paymentMethod={paymentMethod} />;
      case "goal": return <GoalScreen go={go} total={total} rides={visibleCharges.length} />;
      case "split": return <SplitScreen go={go} />;
      case "history": return <HistoryScreen charges={charges} workApps={workApps} />;
      case "settings": return <SettingsScreen go={go} workApps={workApps} setWorkApps={setWorkApps} />;
      case "accessibility": return <AccessibilityScreen go={go} />;
      default: return <HomeDashboard go={go} total={total} rides={visibleCharges.length} lastCharge={visibleCharges.at(-1) ?? null} currentRideReady={hasUnpaidRide && rideAmount > 0} />;
    }
  };
  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "left", "right"]}>
      <StatusBar style="light" />
      <View style={[styles.appShell, { maxWidth: width > 620 ? 520 : undefined }]}>
        <View style={styles.mainContent}>{renderScreen()}</View>
        {!isFlow ? <View style={{ paddingBottom: Math.max(insets.bottom, 8) }}><BottomNav screen={screen} onChange={go} /></View> : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.ink },
  appShell: { flex: 1, width: "100%", alignSelf: "center", backgroundColor: COLORS.ink },
  mainContent: { flex: 1 },
  scrollContent: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 30, gap: 16 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 28 },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  brandMark: { width: 36, height: 36, borderRadius: 11, backgroundColor: COLORS.green, justifyContent: "center", alignItems: "center" },
  brandMarkText: { color: COLORS.ink, fontSize: 21, fontWeight: "900" },
  brandName: { color: COLORS.text, fontSize: 17, fontWeight: "800", letterSpacing: -0.3 },
  brandCaption: { color: COLORS.muted, fontSize: 10, marginTop: 1, letterSpacing: 0.5 },
  circleButton: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, borderColor: COLORS.border, alignItems: "center", justifyContent: "center" },
  greetingBlock: { gap: 5 },
  eyebrow: { color: COLORS.green, fontSize: 10, fontWeight: "800", letterSpacing: 1.3 },
  greeting: { color: COLORS.text, fontSize: 29, fontWeight: "800", letterSpacing: -0.8 },
  helper: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  card: { backgroundColor: COLORS.panel, borderRadius: 22, borderWidth: 1, borderColor: COLORS.border, padding: 18 },
  emptyCard: { alignItems: "center", gap: 8, paddingVertical: 24 },
  emptyTitle: { color: COLORS.text, fontSize: 15, fontWeight: "800", textAlign: "center" },
  emptySubtitle: { color: COLORS.muted, fontSize: 12, lineHeight: 18, textAlign: "center", marginBottom: 4 },
  balanceCard: { marginTop: 10, gap: 12 },
  balanceTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  cardKicker: { color: COLORS.muted, fontSize: 10, fontWeight: "800", letterSpacing: 1.15 },
  chip: { borderRadius: 20, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6 },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontSize: 11, fontWeight: "700" },
  balanceValue: { color: COLORS.text, fontSize: 41, fontWeight: "900", letterSpacing: -1.5 },
  balanceTrend: { flexDirection: "row", alignItems: "center", gap: 6 },
  balanceTrendText: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  metricsRow: { flexDirection: "row", borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 15, gap: 38 },
  metric: { gap: 4 },
  metricLabel: { color: COLORS.muted, fontSize: 11, fontWeight: "600" },
  metricValue: { color: COLORS.text, fontSize: 17, fontWeight: "800" },
  metricValueAccent: { color: COLORS.green },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 8 },
  sectionTitle: { color: COLORS.text, fontSize: 16, fontWeight: "800", letterSpacing: -0.2 },
  sectionAction: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  lastRideCard: { gap: 15 },
  rideTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rideApp: { flexDirection: "row", alignItems: "center", gap: 8 },
  appDot: { width: 9, height: 9, borderRadius: 5 },
  rideAppName: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  rideTime: { color: COLORS.muted, fontSize: 12 },
  rideMain: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 10 },
  rideLabel: { color: COLORS.text, fontSize: 18, fontWeight: "800", marginBottom: 5 },
  rideRoute: { color: COLORS.muted, fontSize: 12 },
  rideAmount: { color: COLORS.green, fontSize: 22, fontWeight: "900" },
  rideDivider: { height: 1, backgroundColor: COLORS.border },
  button: { minHeight: 51, borderRadius: 16, backgroundColor: COLORS.green, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, paddingHorizontal: 18 },
  buttonSecondary: { backgroundColor: COLORS.panelElevated, borderWidth: 1, borderColor: COLORS.border },
  buttonGhost: { backgroundColor: "transparent", minHeight: 40 },
  buttonDisabled: { opacity: 0.75 },
  buttonText: { color: COLORS.ink, fontSize: 14, fontWeight: "800" },
  buttonTextSecondary: { color: COLORS.text },
  buttonTextDisabled: { color: COLORS.muted },
  pressed: { opacity: 0.72 },
  quickGrid: { flexDirection: "row", gap: 10 },
  quickCard: { flex: 1, minHeight: 132, padding: 14, borderRadius: 19, borderColor: COLORS.border, borderWidth: 1, backgroundColor: COLORS.panel, gap: 7 },
  quickIcon: { width: 34, height: 34, borderRadius: 12, backgroundColor: COLORS.greenSoft, alignItems: "center", justifyContent: "center", marginBottom: 2 },
  quickTitle: { color: COLORS.text, fontWeight: "800", fontSize: 13 },
  quickSubtitle: { color: COLORS.muted, fontSize: 11, flex: 1 },
  bottomNav: { height: 71, backgroundColor: "#0D110F", borderTopWidth: 1, borderTopColor: COLORS.border, flexDirection: "row", justifyContent: "space-around", paddingTop: 10 },
  navItem: { width: 74, alignItems: "center", gap: 4 },
  navLabel: { color: COLORS.muted, fontSize: 10, fontWeight: "700" },
  navLabelActive: { color: COLORS.green },
  navIndicator: { width: 4, height: 4, borderRadius: 2, backgroundColor: COLORS.green, marginTop: 1 },
  header: { minHeight: 54, flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 5 },
  headerTitleRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  backButton: { width: 38, height: 38, borderRadius: 13, borderWidth: 1, borderColor: COLORS.border, alignItems: "center", justifyContent: "center" },
  screenTitle: { color: COLORS.text, fontSize: 24, fontWeight: "800", letterSpacing: -0.5 },
  screenSubtitle: { color: COLORS.muted, fontSize: 12, marginTop: 3 },
  statusDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: COLORS.green, marginTop: 13 },
  amountCard: { alignItems: "center", paddingVertical: 28, gap: 10 },
  amountHuge: { color: COLORS.text, fontSize: 45, fontWeight: "900", letterSpacing: -1.5 },
  amountMeta: { flexDirection: "row", alignItems: "center", gap: 6 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.green },
  amountMetaText: { color: COLORS.muted, fontSize: 12 },
  paymentStack: { gap: 10 },
  paymentOption: { minHeight: 80, borderRadius: 19, backgroundColor: COLORS.panel, borderWidth: 1, borderColor: COLORS.border, padding: 13, flexDirection: "row", alignItems: "center", gap: 12 },
  paymentDisabled: { opacity: 0.74 },
  paymentIcon: { width: 46, height: 46, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  paymentIconGreen: { backgroundColor: COLORS.greenSoft },
  paymentCopy: { flex: 1, gap: 3 },
  paymentTitle: { color: COLORS.text, fontSize: 14, fontWeight: "800" },
  paymentSubtitle: { color: COLORS.muted, fontSize: 11 },
  paymentTitleDisabled: { color: "#B5BDB7", fontSize: 14, fontWeight: "800" },
  paymentSubtitleDisabled: { color: "#727A73", fontSize: 11 },
  comingSoon: { alignSelf: "flex-start", borderRadius: 5, backgroundColor: "#2D3225", paddingHorizontal: 6, paddingVertical: 3, marginTop: 3 },
  comingSoonText: { color: COLORS.yellow, fontSize: 9, fontWeight: "900", letterSpacing: 0.7 },
  secureNote: { flexDirection: "row", gap: 9, alignItems: "center", paddingVertical: 13 },
  secureText: { color: COLORS.muted, fontSize: 12, flex: 1 },
  pixStatus: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 20, backgroundColor: COLORS.greenSoft },
  pixStatusText: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  qrCard: { alignItems: "center", paddingVertical: 22, gap: 10 },
  qrFrame: { padding: 13, borderRadius: 18, backgroundColor: "#FFFFFF" },
  qrGrid: { gap: 0 },
  qrRow: { flexDirection: "row", height: 4 },
  qrCell: { width: 4, height: 4, backgroundColor: "#FFFFFF" },
  qrCellFilled: { backgroundColor: "#0A0D0B" },
  pixAmount: { color: COLORS.text, fontSize: 27, fontWeight: "900", marginTop: 3 },
  pixMerchant: { color: COLORS.green, fontSize: 12, fontWeight: "700" },
  pixHint: { color: COLORS.muted, fontSize: 11, textAlign: "center" },
  pixCodeRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 1 },
  pixCodeLabel: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  copyButton: { flexDirection: "row", alignItems: "center", gap: 5, padding: 5 },
  copyText: { color: COLORS.green, fontSize: 12, fontWeight: "800" },
  pixPayload: { color: COLORS.muted, backgroundColor: COLORS.panel, borderRadius: 12, padding: 12, fontSize: 10, lineHeight: 16 },
  cashRideCard: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  cashRideAmount: { color: COLORS.text, fontSize: 26, fontWeight: "900", marginTop: 6 },
  fieldLabel: { color: COLORS.text, fontSize: 14, fontWeight: "800", marginTop: 2 },
  inputShell: { height: 68, borderRadius: 18, borderWidth: 1, borderColor: COLORS.greenLine, backgroundColor: COLORS.panel, flexDirection: "row", alignItems: "center", paddingHorizontal: 18, gap: 10 },
  inputPrefix: { color: COLORS.muted, fontSize: 18, fontWeight: "700" },
  moneyInput: { color: COLORS.text, fontSize: 30, fontWeight: "900", flex: 1, padding: 0 },
  quickCashRow: { flexDirection: "row", gap: 8 },
  cashChip: { flex: 1, alignItems: "center", borderRadius: 11, borderWidth: 1, borderColor: COLORS.border, paddingVertical: 10, backgroundColor: COLORS.panel },
  cashChipActive: { borderColor: COLORS.green, backgroundColor: COLORS.greenSoft },
  cashChipText: { color: COLORS.muted, fontSize: 11, fontWeight: "700" },
  cashChipTextActive: { color: COLORS.green },
  changeCard: { alignItems: "center", gap: 8, paddingVertical: 25, borderColor: COLORS.greenLine, backgroundColor: COLORS.greenSoft },
  changeValue: { color: COLORS.green, fontSize: 42, fontWeight: "900", letterSpacing: -1 },
  changeMeta: { width: "100%", flexDirection: "row", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: "#255A36", paddingTop: 12 },
  changeMetaText: { color: "#9AC5A5", fontSize: 11 },
  centerHint: { color: COLORS.muted, textAlign: "center", fontSize: 11, marginTop: -7 },
  successCircle: { alignSelf: "center", width: 66, height: 66, borderRadius: 33, backgroundColor: COLORS.green, alignItems: "center", justifyContent: "center", marginTop: 3 },
  receiptTitle: { color: COLORS.text, textAlign: "center", fontSize: 27, fontWeight: "900", marginTop: -4 },
  receiptSubtitle: { color: COLORS.muted, fontSize: 13, textAlign: "center", lineHeight: 19, marginTop: -7, marginHorizontal: 24 },
  receiptCard: { gap: 16, marginTop: 6 },
  receiptAmountBlock: { alignItems: "center", gap: 7, paddingVertical: 5 },
  receiptAmount: { color: COLORS.green, fontSize: 35, fontWeight: "900" },
  receiptLine: { height: 1, backgroundColor: COLORS.border },
  receiptRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  receiptKey: { color: COLORS.muted, fontSize: 12, flex: 1 },
  receiptValueLine: { flexDirection: "row", alignItems: "center", gap: 5 },
  receiptValue: { color: COLORS.text, fontSize: 12, fontWeight: "700", textAlign: "right", maxWidth: "62%" },
  goalHero: { gap: 12, paddingVertical: 23 },
  goalValue: { color: COLORS.green, fontSize: 42, fontWeight: "900", letterSpacing: -1 },
  goalTarget: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  goalTargetLabel: { color: COLORS.muted, fontSize: 12 },
  goalTargetValue: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  progressLine: { height: 15, borderRadius: 10, backgroundColor: "#26372C", overflow: "visible", justifyContent: "center", marginTop: 1 },
  progressFill: { height: 15, borderRadius: 10, backgroundColor: COLORS.green },
  progressPercent: { position: "absolute", right: 9, color: COLORS.ink, fontSize: 10, fontWeight: "900" },
  goalHint: { color: COLORS.muted, fontSize: 12 },
  statsGrid: { flexDirection: "row", gap: 10 },
  smallStat: { flex: 1, gap: 5, paddingVertical: 15 },
  smallStatValue: { color: COLORS.text, fontSize: 21, fontWeight: "900" },
  smallStatHint: { color: COLORS.green, fontSize: 10, fontWeight: "700" },
  planCard: { flexDirection: "row", alignItems: "center", gap: 11 },
  planIcon: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.greenSoft },
  planCopy: { flex: 1, gap: 3 },
  planTitle: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  planSubtitle: { color: COLORS.muted, fontSize: 11 },
  planValue: { color: COLORS.green, fontSize: 14, fontWeight: "900" },
  splitTotal: { alignItems: "center", gap: 7, paddingVertical: 23 },
  splitTotalValue: { color: COLORS.text, fontSize: 39, fontWeight: "900" },
  splitRule: { flexDirection: "row", gap: 6, alignItems: "center" },
  splitRuleText: { color: COLORS.muted, fontSize: 11 },
  splitCards: { gap: 10 },
  passengerCard: { gap: 12 },
  passengerTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  passengerNumber: { width: 31, height: 31, borderRadius: 10, backgroundColor: COLORS.greenSoft, alignItems: "center", justifyContent: "center" },
  passengerNumberText: { color: COLORS.green, fontSize: 11, fontWeight: "900" },
  passengerTitle: { color: COLORS.muted, fontSize: 12 },
  passengerAmount: { color: COLORS.text, fontSize: 27, fontWeight: "900", marginTop: -6 },
  historySummary: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: COLORS.greenSoft, borderRadius: 19, borderWidth: 1, borderColor: COLORS.greenLine, padding: 17 },
  historyTotal: { color: COLORS.green, fontSize: 30, fontWeight: "900", marginTop: 4 },
  historyList: { gap: 8 },
  historyRow: { minHeight: 69, padding: 12, flexDirection: "row", alignItems: "center", gap: 11 },
  historyAppIcon: { width: 37, height: 37, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  historyAppDot: { width: 11, height: 11, borderRadius: 6 },
  historyAppCopy: { flex: 1, gap: 3 },
  historyAppName: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  historyAppRides: { color: COLORS.muted, fontSize: 10 },
  historyAppValue: { color: COLORS.text, fontSize: 14, fontWeight: "900", textAlign: "right", minWidth: 72 },
  mpCard: { gap: 15 },
  mpBrand: { flexDirection: "row", alignItems: "center", gap: 11 },
  mpLogo: { width: 40, height: 40, borderRadius: 13, backgroundColor: "#2E66F6", alignItems: "center", justifyContent: "center" },
  mpLogoText: { color: "#FFFFFF", fontSize: 21, fontWeight: "900" },
  mpTitle: { color: COLORS.text, fontSize: 15, fontWeight: "800" },
  mpSubtitle: { color: COLORS.muted, fontSize: 11, marginTop: 3 },
  connectedBadge: { alignSelf: "flex-start", borderRadius: 15, paddingHorizontal: 9, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "#24251F" },
  connectedBadgeOn: { backgroundColor: COLORS.greenSoft },
  connectedDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.yellow },
  connectedDotOn: { backgroundColor: COLORS.green },
  connectedText: { color: COLORS.yellow, fontSize: 10, fontWeight: "800" },
  connectedTextOn: { color: COLORS.green },
  appsSettings: { paddingVertical: 5 },
  appSettingRow: { minHeight: 49, flexDirection: "row", alignItems: "center", gap: 11, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  appSettingName: { color: COLORS.text, fontSize: 13, fontWeight: "700", flex: 1 },
  settingDot: { width: 9, height: 9, borderRadius: 5 },
  toggle: { width: 42, height: 25, borderRadius: 13, backgroundColor: "#303832", padding: 3, justifyContent: "center" },
  toggleOn: { backgroundColor: COLORS.green },
  toggleThumb: { width: 19, height: 19, borderRadius: 10, backgroundColor: "#AAB5AD", alignSelf: "flex-start" },
  toggleThumbOn: { backgroundColor: COLORS.ink, alignSelf: "flex-end" },
  settingsNote: { flexDirection: "row", gap: 8, alignItems: "flex-start", paddingVertical: 13 },
  settingsNoteText: { color: COLORS.muted, fontSize: 11, lineHeight: 16, flex: 1 },
  accessibilitySetting: { minHeight: 72, borderRadius: 19, borderWidth: 1, borderColor: COLORS.greenLine, backgroundColor: COLORS.greenSoft, padding: 13, flexDirection: "row", alignItems: "center", gap: 11 },
  accessibilitySettingIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: "#1B4428", alignItems: "center", justifyContent: "center" },
  accessibilitySettingCopy: { flex: 1, gap: 4 },
  accessibilitySettingTitle: { color: COLORS.text, fontSize: 13, fontWeight: "800" },
  accessibilitySettingSubtitle: { color: "#9AC5A5", fontSize: 11 },
  accessibilityHero: { alignItems: "center", gap: 10, paddingVertical: 6 },
  accessibilityIcon: { width: 64, height: 64, borderRadius: 21, backgroundColor: COLORS.greenSoft, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: COLORS.greenLine },
  accessibilityTitle: { color: COLORS.text, fontSize: 22, fontWeight: "900", textAlign: "center" },
  accessibilityIntro: { color: COLORS.muted, fontSize: 13, lineHeight: 20, textAlign: "center", maxWidth: 330 },
  accessibilityCard: { gap: 12 },
  accessibilityCardTitle: { color: COLORS.text, fontSize: 14, fontWeight: "800" },
  accessibilityBullet: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  accessibilityBulletText: { color: COLORS.muted, fontSize: 12, lineHeight: 18, flex: 1 },
  accessibilityBody: { color: COLORS.muted, fontSize: 12, lineHeight: 19 },
  consentRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 2 },
  checkbox: { width: 22, height: 22, borderRadius: 7, borderWidth: 1, borderColor: COLORS.greenLine, backgroundColor: COLORS.panel, alignItems: "center", justifyContent: "center" },
  checkboxChecked: { backgroundColor: COLORS.green, borderColor: COLORS.green },
  consentText: { color: COLORS.text, fontSize: 12, lineHeight: 18, flex: 1 },
});
