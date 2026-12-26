import { describe, expect, it } from "vitest";
import { appNameFromPackage, parseCaptureAmount, parseCaptureQuery } from "../lib/ride-capture";

describe("Ride capture deep link", () => {
  it("parses amount + source sent by the Android accessibility service", () => {
    expect(parseCaptureQuery({ amount: "23.45", source: "br.com.rapidocar.motorista" })).toEqual({
      amountCents: 2345,
      sourcePackage: "br.com.rapidocar.motorista",
      appName: "RapidoCar",
    });
    expect(parseCaptureQuery({ amount: "10,90", sourcePackage: "com.taxis99" })).toEqual({
      amountCents: 1090,
      sourcePackage: "com.taxis99",
      appName: "99",
    });
  });

  it("rejects invalid amounts", () => {
    expect(parseCaptureQuery({ amount: "0", source: "com.taxis99" })).toBeNull();
    expect(parseCaptureAmount("abc")).toBe(0);
    expect(parseCaptureAmount("")).toBe(0);
  });

  it("maps every supported driver app package to its history name", () => {
    expect(appNameFromPackage("com.taxis99")).toBe("99");
    expect(appNameFromPackage("com.example.rapidocar.driver")).toBe("RapidoCar");
    expect(appNameFromPackage("br.com.logurbano")).toBe("LOG Urbano");
    expect(appNameFromPackage("com.moovecar.passageiro")).toBe("MooveCar");
    expect(appNameFromPackage("com.urbanonorte.app")).toBe("Urbano Norte");
    expect(appNameFromPackage("com.televo.driver")).toBe("Te Levo");
    expect(appNameFromPackage("com.whatsapp")).toBeNull();
  });
});
