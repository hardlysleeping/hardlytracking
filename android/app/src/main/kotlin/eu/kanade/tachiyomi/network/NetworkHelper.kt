package eu.kanade.tachiyomi.network

import android.content.Context
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * The HTTP stack an extension reaches through [eu.kanade.tachiyomi.source.online.HttpSource.network].
 *
 * The published extensions-lib only contains the signature; this is the host's real
 * implementation. Adapted from Mihon's source-api (Apache-2.0) and Suwayomi-Server's NetworkHelper
 * (MPL-2.0), simplified: one OkHttp client, an in-memory cookie jar, and a User-Agent the host may
 * swap for the one a WebView login used.
 */
@Suppress("Unused", "UNUSED_PARAMETER")
class NetworkHelper(context: Context) {

    @Volatile
    private var userAgent: String = DEFAULT_USER_AGENT

    fun defaultUserAgentProvider(): String = userAgent

    fun setUserAgent(value: String) {
        if (value.isBlank()) return
        userAgent = value
    }

    private val cookieJar = MemoryCookieJar()

    val client: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(cookieJar)
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        // Keiyoushi 1.6 extensions validate the default client by these three names (MangaDex
        // 1.6 throws when UncaughtExceptionInterceptor, CloudflareInterceptor or
        // UserAgentInterceptor is missing) and reject BrotliInterceptor/IgnoreGzipInterceptor on
        // the network interceptor list, which this client never adds.
        .addInterceptor(UncaughtExceptionInterceptor())
        .addInterceptor(CloudflareInterceptor(context))
        .addInterceptor(UserAgentInterceptor { userAgent })
        .build()

    @Deprecated("The regular client handles Cloudflare by default")
    @Suppress("UNUSED")
    val cloudflareClient: OkHttpClient get() = client

    /** Add the pairs of a `Cookie:` request header, scoped to [host]. */
    fun addCookies(host: String, cookieHeader: String) {
        if (host.isBlank() || cookieHeader.isBlank()) return
        val cookies = cookieHeader.split(';').mapNotNull { part ->
            val text = part.trim()
            val eq = text.indexOf('=')
            if (eq <= 0) return@mapNotNull null
            val name = text.substring(0, eq).trim()
            val value = text.substring(eq + 1).trim()
            if (name.isEmpty() || value.isEmpty()) return@mapNotNull null
            runCatching {
                Cookie.Builder().name(name).value(value).domain(host).path("/").build()
            }.getOrNull()
        }
        if (cookies.isNotEmpty()) cookieJar.put(host, cookies)
    }

    private class MemoryCookieJar : CookieJar {
        private val byHost = ConcurrentHashMap<String, List<Cookie>>()

        fun put(host: String, cookies: List<Cookie>) {
            val current = byHost[host].orEmpty()
            val names = cookies.map { it.name }.toSet()
            byHost[host] = current.filterNot { it.name in names } + cookies
        }

        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            if (cookies.isNotEmpty()) put(url.host, cookies)
        }

        override fun loadForRequest(url: HttpUrl): List<Cookie> {
            val host = url.host
            val out = mutableListOf<Cookie>()
            for ((domain, cookies) in byHost) {
                val bare = domain.removePrefix(".")
                if (host == bare || host.endsWith(".$bare")) {
                    out.addAll(cookies.filter { it.matches(url) || it.expiresAt > System.currentTimeMillis() })
                }
            }
            return out
        }
    }

    companion object {
        const val DEFAULT_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    }
}
