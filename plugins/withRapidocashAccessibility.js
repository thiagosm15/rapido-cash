const { withAndroidManifest, withDangerousMod, withStringsXml } = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const SERVICE_CLASS = "RapidocashAccessibilityService";
const XML_NAME = "rapidocash_accessibility_service_config";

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
      "Lê somente o valor final de uma corrida autorizada para preencher uma cobrança Pix no Rápido Cash.",
    );
    mod.modResults.resources.string = strings;
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0];
    if (!application) return mod;
    application.service = application.service || [];
    const alreadyAdded = application.service.some(
      (service) => service.$?.["android:name"] === `.accessibility.${SERVICE_CLASS}` || service.$?.["android:name"] === `${javaPackage}.accessibility.${SERVICE_CLASS}`,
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
    return mod;
  });

  return withDangerousMod(config, ["android", async (mod) => {
    const root = mod.modRequest.platformProjectRoot;
    const javaFile = path.join(root, "app", "src", "main", "java", javaPath, `${SERVICE_CLASS}.kt`);
    const xmlFile = path.join(root, "app", "src", "main", "res", "xml", `${XML_NAME}.xml`);
    fs.mkdirSync(path.dirname(javaFile), { recursive: true });
    fs.mkdirSync(path.dirname(xmlFile), { recursive: true });

    fs.writeFileSync(javaFile, `package ${javaPackage}.accessibility

import android.accessibilityservice.AccessibilityService
import android.os.SystemClock
import android.content.Intent
import android.net.Uri
import android.view.accessibility.AccessibilityEvent
import java.util.Locale

class ${SERVICE_CLASS} : AccessibilityService() {
    private val completionMarkers = listOf("corrida finalizada", "valor final", "total da corrida", "valor a receber")
    private val amountPattern = Regex("(?:R\\\\$\\\\s*)?(\\\\d{1,3}(?:\\\\.\\\\d{3})*,\\\\d{2}|\\\\d+(?:[.,]\\\\d{2}))")
    private var lastAmount: String? = null
    private var lastSentAt = 0L

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val sourcePackage = event.packageName?.toString() ?: return
        if (sourcePackage == packageName) return

        val visibleText = buildString {
            event.text?.forEach { append(' ').append(it) }
            event.contentDescription?.let { append(' ').append(it) }
        }.trim()
        val normalized = visibleText.lowercase(Locale.ROOT)
        if (visibleText.isBlank() || completionMarkers.none { normalized.contains(it) }) return

        val amountText = amountPattern.find(visibleText)?.groupValues?.getOrNull(1) ?: return
        val amount = amountText.replace(".", "").replace(',', '.')
        if (amount.toDoubleOrNull()?.let { it > 0.0 } != true) return

        val now = SystemClock.elapsedRealtime()
        if (amount == lastAmount && now - lastSentAt < 4000L) return
        lastAmount = amount
        lastSentAt = now

        val uri = Uri.Builder()
            .scheme("${deepLinkScheme}")
            .authority("capture")
            .appendQueryParameter("amount", amount)
            .appendQueryParameter("source", sourcePackage)
            .build()
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        startActivity(intent)
    }

    override fun onInterrupt() = Unit
}
`, "utf8");

    fs.writeFileSync(xmlFile, `<?xml version="1.0" encoding="utf-8"?>
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/rapidocash_accessibility_service_description"
    android:accessibilityEventTypes="typeWindowStateChanged|typeWindowContentChanged"
    android:accessibilityFlags="flagReportViewIds"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:notificationTimeout="150"
    android:canRetrieveWindowContent="true" />
`, "utf8");

    return mod;
  }]);
}

module.exports = withRapidocashAccessibility;
