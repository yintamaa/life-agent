import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Release signing comes from ~/.gradle/gradle.properties (never the repo):
//   LIFEAGENT_STORE_FILE=/path/to/release.jks
//   LIFEAGENT_STORE_PASSWORD=…  LIFEAGENT_KEY_ALIAS=…  LIFEAGENT_KEY_PASSWORD=…
// Without them the release build is signed with the debug key.
val releaseStore = providers.gradleProperty("LIFEAGENT_STORE_FILE").orNull

// The same public origin is bundled in the desktop and iOS distributions.
// Never ship a relay registration password, query string or userinfo.
val relayOrigin = rootProject.file("../pkg/pairing/default-relay.txt")
    .readText().trim().takeUnless { it.startsWith("#") }.orEmpty()
if (relayOrigin.isNotEmpty()) {
    val u = URI(relayOrigin)
    require(u.scheme == "https" && !u.host.isNullOrEmpty() && u.rawUserInfo == null &&
        u.rawQuery == null && u.rawFragment == null && u.rawPath in listOf("", "/") &&
        !u.rawAuthority.endsWith(":") && (u.port == -1 || u.port in 1..65535) && relayOrigin.length <= 512)
}

android {
    namespace = "io.github.yintamaa.lifeagent"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.yintamaa.lifeagent"
        minSdk = 26
        targetSdk = 35
        versionCode = 17
        versionName = "0.6.2"
        buildConfigField("String", "DEFAULT_RELAY", "\"$relayOrigin\"")
        val certificate = rootProject.file("release-cert.sha256").readText().trim()
        require(certificate.matches(Regex("[0-9a-f]{64}")))
        buildConfigField("String", "RELEASE_CERT_SHA256", "\"$certificate\"")
    }

    signingConfigs {
        if (releaseStore != null) {
            create("release") {
                storeFile = file(releaseStore)
                storePassword = providers.gradleProperty("LIFEAGENT_STORE_PASSWORD").get()
                keyAlias = providers.gradleProperty("LIFEAGENT_KEY_ALIAS").get()
                keyPassword = providers.gradleProperty("LIFEAGENT_KEY_PASSWORD").get()
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        // The UI is Chinese-only and built in code; string resources would add nothing.
        disable += "SetTextI18n"
        // NotifyListener reads the system's redaction placeholder, which has no public R constant.
        disable += "DiscouragedApi"
        // allowBackup="false" is intentional: the outbox and hub token must not be restored elsewhere.
        disable += "DataExtractionRules"
    }
}

dependencies {
    implementation("androidx.core:core:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    // WebSocket relay (Android 8+) and a separate HTTPS client for public releases.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
