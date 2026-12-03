plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.pugotilab.cloud"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.pugotilab.cloud"
        minSdk = 26
        targetSdk = 35
        // O CI define VERSAO_CODIGO (sempre crescente) e VERSAO_NOME. O app atual (Capacitor) era 1.
        versionCode = (System.getenv("VERSAO_CODIGO") ?: "2").toInt()
        versionName = System.getenv("VERSAO_NOME") ?: "0.2.0-beta"
    }
    signingConfigs {
        create("release") {
            val ks = System.getenv("ANDROID_KEYSTORE")
            if (ks != null) {
                storeFile = file(ks)
                storeType = "pkcs12"
                storePassword = System.getenv("ANDROID_KEYSTORE_SENHA")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "pugoticloud"
                keyPassword = System.getenv("ANDROID_KEYSTORE_SENHA")
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            if (System.getenv("ANDROID_KEYSTORE") != null) signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true }
    packaging { resources.excludes += setOf("META-INF/*.kotlin_module", "META-INF/versions/9/previous-compilation-data.bin") }
}

dependencies {
    implementation(project(":motor"))
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.browser:browser:1.8.0")
}
