package eu.kanade.tachiyomi.network

import okhttp3.Response

/**
 * Thrown by [awaitSuccess] for a response OkHttp considers not successful.
 * Adapted from Mihon/keiyoushi (Apache-2.0).
 */
class HttpException(val code: Int) : IllegalStateException("HTTP error $code")
