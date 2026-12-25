package eu.kanade.tachiyomi.network

import android.content.Context

/**
 * Extension-facing JavaScript evaluation hook. The Android host has no bundled JS engine wired
 * into this surface yet, so evaluation fails loudly instead of returning a made-up value.
 */
@Suppress("Unused")
class JavaScriptEngine(@Suppress("UNUSED_PARAMETER") context: Context) {
    suspend fun <T> evaluate(script: String): T =
        throw UnsupportedOperationException("JavaScript evaluation is not available in this host")
}
