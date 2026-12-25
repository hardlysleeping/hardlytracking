package eu.kanade.tachiyomi.network

import android.content.Context
import android.util.Log
import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/**
 * The three interceptors keiyoushi's 1.6 extensions require by simple name on the default client
 * (MangaDex 1.6 throws "UncaughtExceptionInterceptor must be present in default client" otherwise;
 * it also refuses BrotliInterceptor and IgnoreGzipInterceptor, which this client does not add).
 *
 * Modeled on Mihon's network stack (Apache-2.0) and Suwayomi-Server's (MPL-2.0).
 */

private const val TAG = "HardlyTracking"

/** Names the request in extension stack traces; mirrors Mihon's UserAgentInterceptor. */
class UserAgentInterceptor(private val userAgent: () -> String) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (request.header("User-Agent") != null) return chain.proceed(request)
        return chain.proceed(request.newBuilder().header("User-Agent", userAgent()).build())
    }
}

/** Logs a failure the source let escape, then rethrows it unchanged. */
class UncaughtExceptionInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response =
        try {
            chain.proceed(chain.request())
        } catch (error: IOException) {
            Log.w(TAG, "extension request failed: ${error.message}")
            throw error
        } catch (error: RuntimeException) {
            Log.w(TAG, "extension request failed: ${error.message}")
            throw error
        }
}

/**
 * Mihon's CloudflareInterceptor opens a WebView to answer a challenge; this host has no WebView
 * login bridge (see `/capabilities` `webviewBridge:false`), so the class is present by name for
 * the client contract and otherwise passes the request through. A challenge is reported as its
 * HTTP status by the source, not solved here.
 */
class CloudflareInterceptor(@Suppress("UNUSED_PARAMETER") context: Context? = null) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response = chain.proceed(chain.request())
}
