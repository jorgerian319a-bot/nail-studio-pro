# Regras R8 / ProGuard para Nail Studio Pro

# Preserva a ponte JavaScript <-> Android do WebView
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.example.nailstudiopro.MainActivity$AndroidNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}

# Preserva Credential Manager e Google ID Token (Google Sign-In nativo)
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
-keep class com.google.android.gms.auth.** { *; }
-dontwarn androidx.credentials.**
-dontwarn com.google.android.libraries.identity.googleid.**
