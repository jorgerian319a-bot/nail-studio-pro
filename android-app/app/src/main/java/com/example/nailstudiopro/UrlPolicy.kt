package com.example.nailstudiopro

import java.net.URI

/**
 * Regras puras (JVM-testáveis) de validação de URLs e rotas da casca Android.
 */
object UrlPolicy {
    const val LOCAL_OFFLINE_ASSET = "file:///android_asset/offline.html"
    private val ALLOWED_EXTERNAL_SCHEMES = setOf("https", "http", "whatsapp", "tel", "mailto", "geo")

    fun normalizeBaseUrl(baseUrl: String): String = baseUrl.trim().trimEnd('/')

    /**
     * Retorna true somente para HTTPS no mesmo host do Worker (porta padrão 443).
     * Evita falhas de prefixo como "https://<host-do-worker>.outro-site.com".
     */
    fun isWorkerUrl(url: String, baseUrl: String): Boolean {
        return try {
            val uri = URI(url)
            val base = URI(normalizeBaseUrl(baseUrl))
            val scheme = uri.scheme ?: return false
            val host = uri.host ?: return false
            val baseHost = base.host ?: return false
            scheme.equals("https", ignoreCase = true) &&
                host.equals(baseHost, ignoreCase = true) &&
                (uri.port == -1 || uri.port == 443)
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Só permite abrir no navegador do sistema o endpoint exato de início OAuth do próprio Worker.
     */
    fun isWorkerOAuthStartUrl(url: String, baseUrl: String): Boolean {
        if (!isWorkerUrl(url, baseUrl)) return false
        return try {
            URI(url).path == "/api/oauth/start"
        } catch (_: Exception) {
            false
        }
    }

    fun isAllowedExternalUrl(url: String): Boolean {
        return try {
            val scheme = URI(url).scheme?.lowercase() ?: return false
            scheme in ALLOWED_EXTERNAL_SCHEMES
        } catch (_: Exception) {
            false
        }
    }

    fun isLocalOfflineAsset(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        return url == LOCAL_OFFLINE_ASSET || url.startsWith("$LOCAL_OFFLINE_ASSET?")
    }

    fun buildManicureUrl(baseUrl: String): String = "${normalizeBaseUrl(baseUrl)}/App_Manicure.html"

    fun buildAuthReturnUrl(baseUrl: String, encodedQuery: String?, timestampMs: Long): String {
        val q = encodedQuery ?: ""
        return "${normalizeBaseUrl(baseUrl)}/App_Manicure.html?r=$timestampMs#$q"
    }

    fun resolveWebClientId(requested: String?, defaultClientId: String): String? {
        val candidate = requested?.trim()?.takeIf { it.isNotEmpty() && !it.contains("COLE_AQUI") }
            ?: defaultClientId.trim().takeIf { it.isNotEmpty() && !it.contains("COLE_AQUI") }
        return candidate
    }
}
