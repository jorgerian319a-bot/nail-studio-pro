plugins {
    alias(libs.plugins.android.application)
}

fun quoteBuildConfig(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

val workerBaseUrl = (providers.gradleProperty("WORKER_BASE_URL").orNull
    ?.takeIf { it.isNotBlank() }
    ?: "https://nail-studio-pro.nail-studio-pro-worker.workers.dev")
    .trim()
    .trimEnd('/')

val googleWebClientId = (providers.gradleProperty("GOOGLE_WEB_CLIENT_ID").orNull
    ?.takeIf { it.isNotBlank() }
    ?: "COLE_AQUI_O_CLIENT_ID.apps.googleusercontent.com")
    .trim()

android {
    namespace = "com.example.nailstudiopro"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.nailstudio.pro"
        minSdk = 24
        targetSdk = 36
        versionCode = 42
        versionName = "4.1.1"

        buildConfigField("String", "WORKER_BASE_URL", quoteBuildConfig(workerBaseUrl))
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", quoteBuildConfig(googleWebClientId))
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        aidl = false
        buildConfig = true
        shaders = false
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.kotlinx.coroutines.android)

    // Login Google nativo (Credential Manager) + Google Play Services Auth
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(libs.googleid)
    implementation(libs.play.services.auth)

    // Testes unitários locais (JVM)
    testImplementation(libs.junit)
}
