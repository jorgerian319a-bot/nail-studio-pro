package com.example.nailstudiopro

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlPolicyTest {

    private val base = "https://nail-studio-pro.exemplo.workers.dev"

    @Test
    fun isWorkerUrl_acceptsSameHttpsHostOnly() {
        assertTrue(UrlPolicy.isWorkerUrl("$base/App_Manicure.html", base))
        assertTrue(UrlPolicy.isWorkerUrl("$base:443/api/rpc", "$base/"))
        assertFalse(UrlPolicy.isWorkerUrl("http://nail-studio-pro.exemplo.workers.dev/App_Manicure.html", base))
        assertFalse(UrlPolicy.isWorkerUrl("https://nail-studio-pro.exemplo.workers.dev.evil.com/App_Manicure.html", base))
        assertFalse(UrlPolicy.isWorkerUrl("https://nail-studio-pro.exemplo.workers.dev:8443/App_Manicure.html", base))
        assertFalse(UrlPolicy.isWorkerUrl("https://google.com", base))
    }

    @Test
    fun isWorkerOAuthStartUrl_restrictsExactPath() {
        assertTrue(UrlPolicy.isWorkerOAuthStartUrl("$base/api/oauth/start?intent=calendar&app=1", base))
        assertFalse(UrlPolicy.isWorkerOAuthStartUrl("$base/api/oauth/callback", base))
        assertFalse(UrlPolicy.isWorkerOAuthStartUrl("https://evil.com/api/oauth/start", base))
    }

    @Test
    fun isAllowedExternalUrl_blocksUnsafeSchemes() {
        assertTrue(UrlPolicy.isAllowedExternalUrl("https://wa.me/5511999999999"))
        assertTrue(UrlPolicy.isAllowedExternalUrl("whatsapp://send?text=oi"))
        assertTrue(UrlPolicy.isAllowedExternalUrl("tel:+5511999999999"))
        assertTrue(UrlPolicy.isAllowedExternalUrl("mailto:contato@exemplo.com"))
        assertFalse(UrlPolicy.isAllowedExternalUrl("javascript:alert(1)"))
        assertFalse(UrlPolicy.isAllowedExternalUrl("file:///etc/passwd"))
        assertFalse(UrlPolicy.isAllowedExternalUrl("intent://scan/#Intent;end"))
    }

    @Test
    fun buildAuthReturnUrl_putsQueryInFragmentWithCacheBuster() {
        val url = UrlPolicy.buildAuthReturnUrl("$base/", "gcal=connected", 1700000000L)
        assertEquals("$base/App_Manicure.html?r=1700000000#gcal=connected", url)
    }

    @Test
    fun resolveWebClientId_fallsBackToDefaultAndRejectsPlaceholders() {
        assertEquals(
            "abc.apps.googleusercontent.com",
            UrlPolicy.resolveWebClientId("abc.apps.googleusercontent.com", "def.apps.googleusercontent.com")
        )
        assertEquals(
            "def.apps.googleusercontent.com",
            UrlPolicy.resolveWebClientId(null, "def.apps.googleusercontent.com")
        )
        assertEquals(
            "def.apps.googleusercontent.com",
            UrlPolicy.resolveWebClientId("COLE_AQUI_O_CLIENT_ID", "def.apps.googleusercontent.com")
        )
        assertNull(
            UrlPolicy.resolveWebClientId("", "COLE_AQUI_O_CLIENT_ID.apps.googleusercontent.com")
        )
    }
}
