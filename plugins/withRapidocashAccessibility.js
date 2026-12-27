const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
  withStringsXml,
} = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const SERVICE_CLASS = "RapidocashAccessibilityService";
const MONITOR_CLASS = "RapidocashMonitorService";
const BUBBLE_CLASS = "RapidocashFloatingBubble";
const BOOT_RECEIVER_CLASS = "RapidocashBootReceiver";
const MODULE_CLASS = "RapidocashAccessibilityModule";
const PACKAGE_CLASS = "RapidocashAccessibilityPackage";
const XML_NAME = "rapidocash_accessibility_service_config";
const KOTLIN_SRC_DIR = path.join(__dirname, "rapidocash-android");

const REQUIRED_PERMISSIONS = [
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_SPECIAL_USE",
  "android.permission.RECEIVE_BOOT_COMPLETED",
  "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
  "android.permission.WAKE_LOCK",
  "android.permission.POST_NOTIFICATIONS",
];

function withRapidocashAccessibility(config) {
  const applicationId = config.android?.package || "com.rapidocash.app";
  const javaPackage = applicationId;
  const javaPath = `${javaPackage.replace(/\./g, "/")}/accessibility`;
  const deepLinkScheme = `manus${applicationId.replace(/\./g, "")}`;

  config = withStringsXml(config, (mod) => {
    const strings = mod.modResults.resources.string || [];
    const upsert = (name, value) => {
      const existing = strings.find((item) => item.$?.name === name);
      if (existing) existing._ = value;
      else strings.push({ $: { name }, _: value });
    };
    upsert("rapidocash_accessibility_service_label", "Rápido Cash — leitura da corrida");
    upsert(
      "rapidocash_accessibility_service_description",
      "Lê somente o valor final da corrida mostrado pelos aplicativos de motorista suportados (99, RapidoCar, LOG Urbano, MooveCar, Urbano Norte e Te Levo) e abre o Rápido Cash no Pix com esse valor.",
    );
    mod.modResults.resources.string = strings;
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    manifest["uses-permission"] = manifest["uses-permission"] || [];
    for (const permission of REQUIRED_PERMISSIONS) {
      if (!manifest["uses-permission"].some((entry) => entry.$?.["android:name"] === permission)) {
        manifest["uses-permission"].push({ $: { "android:name": permission } });
      }
    }

    const application = mod.modResults.manifest.application?.[0];
    if (!application) return mod;
    application.service = application.service || [];
    const alreadyAdded = application.service.some(
      (service) =>
        service.$?.["android:name"] === `.accessibility.${SERVICE_CLASS}` ||
        service.$?.["android:name"] === `${javaPackage}.accessibility.${SERVICE_CLASS}`,
    );
    if (!alreadyAdded) {
      application.service.push({
        $: {
          "android:name": `.accessibility.${SERVICE_CLASS}`,
          "android:permission": "android.permission.BIND_ACCESSIBILITY_SERVICE",
          "android:exported": "true",
          "android:label": "@string/rapidocash_accessibility_service_label",
        },
        "intent-filter": [
          {
            action: [{ $: { "android:name": "android.accessibilityservice.AccessibilityService" } }],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.accessibilityservice",
              "android:resource": `@xml/${XML_NAME}`,
            },
          },
        ],
      });
    }

    if (!application.service.some((service) => service.$?.["android:name"] === `.accessibility.${MONITOR_CLASS}`)) {
      application.service.push({
        $: {
          "android:name": `.accessibility.${MONITOR_CLASS}`,
          "android:exported": "false",
          "android:foregroundServiceType": "specialUse",
        },
        property: [
          {
            $: {
              "android:name": "android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE",
              "android:value": "Informa ao motorista se a leitura automática do valor da corrida está ativa.",
            },
          },
        ],
      });
    }

    application.receiver = application.receiver || [];
    if (!application.receiver.some((receiver) => receiver.$?.["android:name"] === `.accessibility.${BOOT_RECEIVER_CLASS}`)) {
      application.receiver.push({
        $: {
          "android:name": `.accessibility.${BOOT_RECEIVER_CLASS}`,
          "android:exported": "false",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.intent.action.BOOT_COMPLETED" } },
              { $: { "android:name": "android.intent.action.MY_PACKAGE_REPLACED" } },
            ],
          },
        ],
      });
    }
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    const importLine = `import ${javaPackage}.accessibility.${PACKAGE_CLASS}`;
    if (!contents.includes(importLine)) {
      contents = contents.replace(/^(package [^\n]+\n)/, `$1\n${importLine}\n`);
    }
    if (!contents.includes(`${PACKAGE_CLASS}()`)) {
      if (/PackageList\(this\)\.packages\.apply\s*\{/.test(contents)) {
        // New template: `PackageList(this).packages.apply { ... }` – inject inside the block.
        contents = contents.replace(
          /PackageList\(this\)\.packages\.apply\s*\{(\s*(?:\/\/[^\n]*\n\s*)*)/,
          (match, inner) => `PackageList(this).packages.apply {${inner}          add(${PACKAGE_CLASS}())\n`,
        );
      } else {
        contents = contents.replace(
          /PackageList\(this\)\.packages(?!\.)/,
          `PackageList(this).packages.apply { add(${PACKAGE_CLASS}()) }`,
        );
      }
    }
    mod.modResults.contents = contents;
    return mod;
  });

  return withDangerousMod(config, ["android", async (mod) => {
    const root = mod.modRequest.platformProjectRoot;
    const targetDir = path.join(root, "app", "src", "main", "java", javaPath);
    const xmlFile = path.join(root, "app", "src", "main", "res", "xml", `${XML_NAME}.xml`);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.mkdirSync(path.dirname(xmlFile), { recursive: true });

    for (const [fileName, classSuffix] of [
      [SERVICE_CLASS, SERVICE_CLASS],
      [MONITOR_CLASS, MONITOR_CLASS],
      [BUBBLE_CLASS, BUBBLE_CLASS],
      [MODULE_CLASS, MODULE_CLASS],
      [PACKAGE_CLASS, PACKAGE_CLASS],
    ]) {
      const source = fs.readFileSync(path.join(KOTLIN_SRC_DIR, `${fileName}.kt`), "utf8");
      const output = source
        .replace(/__PACKAGE__/g, javaPackage)
        .replace(/__SCHEME__/g, deepLinkScheme);
      fs.writeFileSync(path.join(targetDir, `${classSuffix}.kt`), output, "utf8");
    }

    fs.writeFileSync(
      xmlFile,
      `<?xml version="1.0" encoding="utf-8"?>
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/rapidocash_accessibility_service_description"
    android:accessibilityEventTypes="typeWindowStateChanged|typeWindowContentChanged|typeViewTextChanged"
    android:accessibilityFlags="flagReportViewIds|flagIncludeNotImportantViews|flagRetrieveInteractiveWindows"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:notificationTimeout="100"
    android:canRetrieveWindowContent="true" />
`,
      "utf8",
    );

    return mod;
  }]);
}

module.exports = withRapidocashAccessibility;
