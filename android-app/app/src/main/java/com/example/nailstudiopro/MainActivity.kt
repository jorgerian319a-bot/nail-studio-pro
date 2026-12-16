package com.example.nailstudiopro

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Message
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import androidx.lifecycle.lifecycleScope
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import java.io.File
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Nail Studio Pro — casca Android (WebView) unificada para o backend Cloudflare Worker.
 *
 * Recursos nativos:
 * - Login Google em 1 toque via Credential Manager (devolve ID Token ao frontend -> RPC authGoogleNative).
 * - Fluxo OAuth externo restrito a /api/oauth/start para Google Agenda + retorno nailstudiopro://auth.
 * - Upload de fotos com seletor combinado (Câmera via FileProvider + Galeria múltipla).
 * - Share sheet nativo (Intent.ACTION_SEND), área de transferência thread-safe e tela offline amigável.
 */
class MainActivity : ComponentActivity() {

    companion object {
        val BASE_URL: String = UrlPolicy.normalizeBaseUrl(BuildConfig.WORKER_BASE_URL)
        private val DEFAULT_WEB_CLIENT_ID: String = BuildConfig.GOOGLE_WEB_CLIENT_ID.trim()
        private const val CAMERA_CACHE_MAX_AGE_MS = 60L * 60L * 1000L
    }

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingCameraFile: File? = null
    private var lastTargetUrl: String = UrlPolicy.buildManicureUrl(BASE_URL)

    private val credentialManager by lazy { CredentialManager.create(this) }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        val cameraUri = pendingCameraUri
        val cameraFile = pendingCameraFile
        filePathCallback = null
        pendingCameraUri = null
        pendingCameraFile = null

        if (callback == null) {
            cleanupTempFile(cameraFile)
            return@registerForActivityResult
        }

        if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            val results: Array<Uri>? = when {
                data?.clipData != null -> {
                    cleanupTempFile(cameraFile)
                    val clip = data.clipData!!
                    Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                }
                data?.data != null -> {
                    cleanupTempFile(cameraFile)
                    arrayOf(data.data!!)
                }
                cameraUri != null && cameraFile != null && cameraFile.exists() && cameraFile.length() > 0L -> {
                    arrayOf(cameraUri)
                }
                else -> {
                    cleanupTempFile(cameraFile)
                    null
                }
            }
            callback.onReceiveValue(results)
        } else {
            cleanupTempFile(cameraFile)
            callback.onReceiveValue(null)
        }
    }

    private fun cleanupTempFile(file: File?) {
        try {
            if (file != null && file.exists()) {
                file.delete()
            }
        } catch (_: Exception) {}
    }

    private fun createCameraPhotoTarget(): Pair<File, Uri>? {
        return try {
            val dir = File(cacheDir, "camera").apply { mkdirs() }
            val cutoff = System.currentTimeMillis() - CAMERA_CACHE_MAX_AGE_MS
            dir.listFiles()?.forEach { old ->
                if (old.isFile && old.lastModified() < cutoff) {
                    old.delete()
                }
            }
            val file = File(dir, "photo_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", file)
            file to uri
        } catch (_: Exception) {
            null
        }
    }

    /** Chama uma função global da página com argumento de texto escapado via JSON. */
    private fun sendJs(function: String, value: String) {
        val arg = JSONObject.quote(value)
        webView.post {
            webView.evaluateJavascript(
                "if (typeof window.$function === 'function') { window.$function($arg); }",
                null
            )
        }
    }

    // --------------------------------------------------- LOGIN GOOGLE NATIVO
    private fun startGoogleSignIn(requestedClientId: String?) {
        val webClientId = UrlPolicy.resolveWebClientId(requestedClientId, DEFAULT_WEB_CLIENT_ID)
        if (webClientId == null) {
            sendJs(
                "onNativeGoogleError",
                "GOOGLE_WEB_CLIENT_ID não configurado no APK. Defina -PGOOGLE_WEB_CLIENT_ID no build."
            )
            return
        }

        val option = GetSignInWithGoogleOption.Builder(webClientId).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()

        lifecycleScope.launch {
            try {
                val result = credentialManager.getCredential(this@MainActivity, request)
                val credential = result.credential
                if (credential is CustomCredential &&
                    credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
                ) {
                    val google = GoogleIdTokenCredential.createFrom(credential.data)
                    sendJs("onNativeGoogleIdToken", google.idToken)
                } else {
                    sendJs("onNativeGoogleError", "O Android devolveu um tipo de login inesperado.")
                }
            } catch (_: GetCredentialCancellationException) {
                sendJs("onNativeGoogleError", "CANCELADO")
            } catch (_: NoCredentialException) {
                sendJs(
                    "onNativeGoogleError",
                    "Nenhuma conta Google encontrada neste celular. Adicione em Configurações > Contas e tente novamente."
                )
            } catch (_: GoogleIdTokenParsingException) {
                sendJs("onNativeGoogleError", "Resposta do Google inválida. Tente novamente.")
            } catch (e: GetCredentialException) {
                sendJs(
                    "onNativeGoogleError",
                    "Falha no login Google (${e.type}). Verifique o cliente OAuth Android (SHA-1) no Google Cloud."
                )
            }
        }
    }

    private fun signOutGoogle() {
        lifecycleScope.launch {
            try {
                credentialManager.clearCredentialState(ClearCredentialStateRequest())
            } catch (_: Exception) {}
        }
    }

    // --------------------------------------------------- PONTE JAVASCRIPT
    inner class AndroidNativeBridge(private val context: Context) {

        @JavascriptInterface
        fun copyToClipboard(text: String) {
            runOnUiThread {
                try {
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    val clip = ClipData.newPlainText("NailStudioPro", text)
                    clipboard.setPrimaryClip(clip)
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun openExternalUrl(url: String) {
            runOnUiThread { openExternally(url) }
        }

        @JavascriptInterface
        fun shareText(title: String, text: String) {
            runOnUiThread {
                try {
                    val sendIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        if (title.isNotBlank()) {
                            putExtra(Intent.EXTRA_SUBJECT, title)
                        }
                        putExtra(Intent.EXTRA_TEXT, text)
                    }
                    val chooser = Intent.createChooser(
                        sendIntent,
                        title.ifBlank { "Compartilhar" }
                    )
                    startActivity(chooser)
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun hasNativeGoogleSignIn(): Boolean =
            UrlPolicy.resolveWebClientId(null, DEFAULT_WEB_CLIENT_ID) != null

        @JavascriptInterface
        fun signInWithGoogle() {
            runOnUiThread { startGoogleSignIn(null) }
        }

        @JavascriptInterface
        fun signInWithGoogle(webClientId: String?) {
            runOnUiThread { startGoogleSignIn(webClientId) }
        }

        @JavascriptInterface
        fun signOut() {
            runOnUiThread { signOutGoogle() }
        }

        /**
         * Abre o início do OAuth no navegador do sistema (para Google Agenda / OAuth web).
         * Estritamente restrito a HTTPS no host do Worker e path /api/oauth/start.
         */
        @JavascriptInterface
        fun openInSystemBrowser(url: String) {
            if (!UrlPolicy.isWorkerOAuthStartUrl(url, BASE_URL)) return
            runOnUiThread { openExternally(url) }
        }

        /** Recarrega a última URL do Worker a partir da tela offline amigável. */
        @JavascriptInterface
        fun retryLastUrl() {
            runOnUiThread {
                val target = if (UrlPolicy.isWorkerUrl(lastTargetUrl, BASE_URL)) {
                    lastTargetUrl
                } else {
                    UrlPolicy.buildManicureUrl(BASE_URL)
                }
                webView.loadUrl(target)
            }
        }

        @JavascriptInterface
        fun appVersion(): String = BuildConfig.VERSION_NAME
    }

    private fun openExternally(url: String): Boolean {
        if (!UrlPolicy.isAllowedExternalUrl(url)) return false
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Trata o retorno do OAuth via deep link: nailstudiopro://auth?<query>
     * carrega BASE_URL/App_Manicure.html?r=<ts>#<query>.
     */
    private fun handleAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "nailstudiopro" && data.host == "auth") {
            val target = UrlPolicy.buildAuthReturnUrl(BASE_URL, data.encodedQuery, System.currentTimeMillis())
            lastTargetUrl = target
            webView.loadUrl(target)
        }
    }

    /**
     * Rotas do próprio Worker (e offline.html) ficam no WebView; qualquer domínio terceiro
     * abre fora do app, impedindo acesso de terceiros à ponte AndroidNative.
     */
    private fun handleNavigation(url: String, loadWorkerInMainWebView: Boolean = false): Boolean {
        if (UrlPolicy.isLocalOfflineAsset(url)) {
            return false
        }
        if (UrlPolicy.isWorkerUrl(url, BASE_URL)) {
            lastTargetUrl = url
            if (loadWorkerInMainWebView) {
                webView.loadUrl(url)
                return true
            }
            return false
        }
        openExternally(url)
        return true
    }

    /** Recolhe a barra de botões de navegação do Android (modo imersivo sticky) mantendo o topo visível. */
    private fun hideNavigationBar() {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.navigationBars())
            isAppearanceLightStatusBars = false
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Edge-to-edge com barra de navegação inferior recolhida automaticamente (gesto para reexibir)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        hideNavigationBar()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.allowFileAccessFromFileURLs = false
            settings.allowUniversalAccessFromFileURLs = false
            settings.setSupportMultipleWindows(true)
            settings.javaScriptCanOpenWindowsAutomatically = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.userAgentString = "${settings.userAgentString} NailStudioProAndroidApp/4.1"
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true

            addJavascriptInterface(AndroidNativeBridge(this@MainActivity), "AndroidNative")

            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                    super.onPageStarted(view, url, favicon)
                    if (url != null && UrlPolicy.isWorkerUrl(url, BASE_URL)) {
                        lastTargetUrl = url
                    }
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val url = request?.url?.toString() ?: return false
                    return handleNavigation(url, loadWorkerInMainWebView = false)
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?
                ) {
                    if (request?.isForMainFrame == true) {
                        val failedUrl = request.url?.toString() ?: ""
                        if (!UrlPolicy.isLocalOfflineAsset(failedUrl)) {
                            if (UrlPolicy.isWorkerUrl(failedUrl, BASE_URL)) {
                                lastTargetUrl = failedUrl
                            }
                            view?.loadUrl(UrlPolicy.LOCAL_OFFLINE_ASSET)
                            return
                        }
                    }
                    super.onReceivedError(view, request, error)
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    cleanupTempFile(pendingCameraFile)
                    pendingCameraUri = null
                    pendingCameraFile = null
                    this@MainActivity.filePathCallback = filePathCallback

                    return try {
                        val acceptTypes = fileChooserParams?.acceptTypes
                            ?.filter { it.isNotBlank() }
                            .orEmpty()
                        val wantsImage = acceptTypes.isEmpty() ||
                            acceptTypes.any { it.startsWith("image/") || it == "*/*" }
                        val allowMultiple = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE

                        val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = if (acceptTypes.size == 1) acceptTypes.first() else "image/*"
                            if (acceptTypes.size > 1) {
                                putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                            }
                            if (allowMultiple) {
                                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                            }
                        }

                        var cameraIntent: Intent? = null
                        if (wantsImage) {
                            val probe = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                            if (probe.resolveActivity(packageManager) != null) {
                                val target = createCameraPhotoTarget()
                                if (target != null) {
                                    pendingCameraFile = target.first
                                    pendingCameraUri = target.second
                                    cameraIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                                        putExtra(MediaStore.EXTRA_OUTPUT, target.second)
                                        addFlags(
                                            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                                                Intent.FLAG_GRANT_READ_URI_PERMISSION
                                        )
                                    }
                                }
                            }
                        }

                        val chooserIntent = Intent(Intent.ACTION_CHOOSER).apply {
                            putExtra(Intent.EXTRA_INTENT, contentIntent)
                            putExtra(Intent.EXTRA_TITLE, "Selecionar ou tirar foto")
                            if (cameraIntent != null) {
                                putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(cameraIntent))
                            }
                        }

                        fileChooserLauncher.launch(chooserIntent)
                        true
                    } catch (_: Exception) {
                        cleanupTempFile(pendingCameraFile)
                        pendingCameraUri = null
                        pendingCameraFile = null
                        this@MainActivity.filePathCallback = null
                        false
                    }
                }

                override fun onCreateWindow(
                    view: WebView?,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?
                ): Boolean {
                    val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                    val temp = WebView(this@MainActivity)
                    temp.webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val url = request?.url?.toString()
                            if (!url.isNullOrBlank()) {
                                handleNavigation(url, loadWorkerInMainWebView = true)
                            }
                            temp.destroy()
                            return true
                        }
                    }
                    transport.webView = temp
                    resultMsg.sendToTarget()
                    return true
                }
            }
        }

        // Respeita statusBar + displayCutout (notch/câmera) no topo e teclado virtual (IME) na base;
        // a barra de navegação inferior fica recolhida para uso em tela cheia mobile.
        ViewCompat.setOnApplyWindowInsetsListener(webView) { v, insets ->
            val topBars = insets.getInsets(
                WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(
                topBars.left,
                topBars.top,
                topBars.right,
                ime.bottom
            )
            insets
        }

        setContentView(webView)
        ViewCompat.requestApplyInsets(webView)

        // Abertura normal ou retorno do OAuth (nailstudiopro://auth?...)
        if (intent?.data?.scheme == "nailstudiopro") {
            handleAuthIntent(intent)
        } else {
            val initialUrl = UrlPolicy.buildManicureUrl(BASE_URL)
            lastTargetUrl = initialUrl
            webView.loadUrl(initialUrl, mapOf("Cache-Control" to "no-cache"))
        }

        // Botão Voltar físico/gesto integrado com modais/abas do app web
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (UrlPolicy.isLocalOfflineAsset(webView.url)) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    return
                }
                webView.evaluateJavascript(
                    "(typeof window.handleAndroidBackButton === 'function') ? window.handleAndroidBackButton() : 'NONE'"
                ) { result ->
                    val clean = result?.trim('"') ?: "NONE"
                    if (clean == "HANDLED") {
                        return@evaluateJavascript
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            hideNavigationBar()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        cleanupTempFile(pendingCameraFile)
        pendingCameraFile = null
        pendingCameraUri = null
        webView.destroy()
        super.onDestroy()
    }
}
