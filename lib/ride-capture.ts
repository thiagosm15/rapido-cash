export type CapturePayload = {
  amountCents: number;
  sourcePackage: string | null;
  appName: string | null;
  /** Opened from the floating button: no value read, the driver types it. */
  manual: boolean;
};

const PACKAGE_TO_APP: Array<[string, string]> = [
  // Exact driver app packages from Google Play.
  ["com.app99.driver", "99"],
  ["com.taxis99", "99"],
  ["br.com.devbase.rapidocar.", "RapidoCar"],
  ["br.com.devbase.logurbano.", "LOG Urbano"],
  ["br.com.logurbano.driver", "LOG Urbano"],
  ["br.com.moovecar.", "MooveCar"],
  ["br.com.urbanonorte.", "Urbano Norte"],
  ["br.com.televomobilearaxa.", "Te Levo"],
  ["taxis99", "99"],
  ["didiglobal.com.didi99", "99"],
  ["rapido", "RapidoCar"],
  ["logurbano", "LOG Urbano"],
  ["log.urbano", "LOG Urbano"],
  ["moovecar", "MooveCar"],
  ["moove.car", "MooveCar"],
  ["urbanonorte", "Urbano Norte"],
  ["urbano.norte", "Urbano Norte"],
  ["televo", "Te Levo"],
  ["te.levo", "Te Levo"],
];

export function appNameFromPackage(sourcePackage: string | null | undefined): string | null {
  if (!sourcePackage) return null;
  const pkg = sourcePackage.toLowerCase();
  const match = PACKAGE_TO_APP.find(([fragment]) => pkg.includes(fragment));
  return match ? match[1] : null;
}

/** Parses the deep-link amount (e.g. "23.45" or "23,45") into cents; returns 0 when invalid. */
export function parseCaptureAmount(raw: string | null | undefined): number {
  if (!raw) return 0;
  const normalized = raw.replace(",", ".");
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0 || value >= 100_000) return 0;
  return Math.round(value * 100);
}

export function parseCaptureQuery(query: Record<string, string | string[] | undefined>): CapturePayload | null {
  const pick = (key: string) => {
    const value = query[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const manual = pick("manual") === "1" || pick("manual") === "true";
  const amountCents = parseCaptureAmount(pick("amount"));
  if (amountCents <= 0 && !manual) return null;
  const sourcePackage = pick("source") ?? pick("sourcePackage") ?? null;
  return { amountCents, sourcePackage, appName: appNameFromPackage(sourcePackage), manual };
}
