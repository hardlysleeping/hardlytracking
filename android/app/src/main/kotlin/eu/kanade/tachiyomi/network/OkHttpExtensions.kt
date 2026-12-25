@file:Suppress("Unused", "UnusedReceiverParameter", "RedundantSuspendModifier")

package eu.kanade.tachiyomi.network

import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response
import rx.Observable
import rx.Subscriber
import rx.Subscription
import rx.subscriptions.Subscriptions
import java.io.IOException
import kotlin.coroutines.resumeWithException

/**
 * Suspend bridges over OkHttp's [Call], as extensions-lib 1.6 declares them.
 * Adapted from Mihon's source-api (Apache-2.0) and Suwayomi-Server (MPL-2.0).
 */
private suspend fun Call.awaitWith(callStack: Array<StackTraceElement>): Response =
    suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation {
            try {
                cancel()
            } catch (_: Throwable) {
                // ignore
            }
        }
        enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isCancelled) return
                    val exception = IOException(e.message, e).apply { stackTrace = callStack }
                    continuation.resumeWithException(exception)
                }

                override fun onResponse(call: Call, response: Response) {
                    continuation.resume(response) { _, value, _ -> value.close() }
                }
            },
        )
    }

suspend fun Call.await(): Response {
    val callStack = Exception().stackTrace.run { copyOfRange(1, size) }
    return awaitWith(callStack)
}

/** Like [await] but throws [HttpException] when the response is not successful. */
suspend fun Call.awaitSuccess(): Response {
    val callStack = Exception().stackTrace.run { copyOfRange(1, size) }
    val response = awaitWith(callStack)
    if (!response.isSuccessful) {
        response.close()
        throw HttpException(response.code).apply { stackTrace = callStack }
    }
    return response
}

/**
 * Deprecated RxJava bridge kept for older extensions. Runs the call synchronously on subscribe:
 * the host always consumes these through [eu.kanade.tachiyomi.source.awaitSingle], one value.
 */
@Deprecated("Use suspend APIs instead")
fun Call.asObservable(): Observable<Response> =
    Observable.unsafeCreate { subscriber: Subscriber<in Response> ->
        val call = clone()
        val cancel: Subscription = Subscriptions.create { runCatching { call.cancel() } }
        subscriber.add(cancel)
        try {
            val response = call.execute()
            if (!subscriber.isUnsubscribed) {
                subscriber.onNext(response)
                subscriber.onCompleted()
            }
        } catch (error: Exception) {
            if (!subscriber.isUnsubscribed) subscriber.onError(error)
        }
    }

@Deprecated("Use suspend APIs instead")
fun Call.asObservableSuccess(): Observable<Response> =
    asObservable().doOnNext { response ->
        if (!response.isSuccessful) {
            response.close()
            throw HttpException(response.code)
        }
    }
