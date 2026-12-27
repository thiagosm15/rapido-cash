import { describe, expect, it } from "vitest";
import { appNameFromPackage, parseCaptureAmount, parseCaptureQuery } from "../lib/ride-capture";

describe("Ride capture deep link", () => {
  it("maps the exact driver app packages", () => {
    expect(appNameFromPackage("br.com.devbase.rapidocar.prestador")).toBe("RapidoCar");
    expect(appNameFromPackage("com.app99.driver")).toBe("99");
    expect(appNameFromPackage("br.com.devbase.logurbano.prestador")).toBe("LOG Urbano");
    expect(appNameFromPackage("br.com.moovecar.taxi.drivermachine")).toBe("MooveCar");
    expect(appNameFromPackage("br.com.urbanonorte.taxi.drivermachine")).toBe("Urbano Norte");
    expect(appNameFromPackage("br.com.televomobilearaxa.taxi.drivermachine")).toBe("Te Levo");
    expect(appNameFromPackage("com.android.chrome")).toBeNull();
  });

  it("parses amount + source sent by the Android accessibility service", () => {
    expect(parseCaptureQuery({ amount: "23.45", source: "br.com.rapidocar.motorista" })).toEqual({
      amountCents: 2345,
      sourcePackage: "br.com.rapidocar.motorista",
      appName: "RapidoCar",
      manual: false,
    });
    expect(parseCaptureQuery({ amount: "10,90", sourcePackage: "com.taxis99" })).toEqual({
      amountCents: 1090,
      sourcePackage: "com.taxis99",
      appName: "99",
      manual: false,
    });
  });

  it("rejects invalid amounts", () => {
    expect(parseCaptureQuery({ amount: "0", source: "com.taxis99" })).toBeNull();
    expect(parseCaptureAmount("abc")).toBe(0);
    expect(parseCaptureAmount("")).toBe(0);
  });

  it("opens the Pix screen from the floating button even without a read value", () => {
    expect(parseCaptureQuery({ manual: "1", source: "com.example.driver" })).toEqual({
      amountCents: 0,
      sourcePackage: "com.example.driver",
      appName: null,
      manual: true,
    });
    expect(parseCaptureQuery({ manual: "1", amount: "14.90", source: "br.com.rapidocar" })).toEqual({
      amountCents: 1490,
      sourcePackage: "br.com.rapidocar",
      appName: "RapidoCar",
      manual: true,
    });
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
