package ing.hardlysleep.hardlytracking

import android.content.Context
import android.util.Log
import ing.hardlysleep.hardlytracking.extensions.HostFailure
import ing.hardlysleep.hardlytracking.extensions.Invocation
import ing.hardlysleep.hardlytracking.extensions.MihonHost
import ing.hardlysleep.hardlytracking.extensions.rootMessage
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.Locale

/**
 * The on-device extension host: the same `/dalvik` protocol M-Extension-Server serves on a desktop,
 * answered from inside the app with ART (no JVM, no emulation, no second process).
 *
 * Routes:
 *   GET  /capabilities          -> what this host can do
 *   POST /dalvik                -> {"method": ..., ...} one call, one JSON answer
 *   GET  /image/<uuid>          -> an image the extension's source minted, fetched with its headers
 *   GET  /stop                  -> stop serving
 *
 * CORS is allowed for any origin on every route: a browser tab (the dev build) and the WebView may
 * both call a loopback port directly, and nothing here is cookie-authenticated.
 */
class DalvikServer private constructor(context: Context) {

    private val context: Context = context.applicationContext
    private val host: MihonHost = MihonHost.get(this.context)
    private var socket: ServerSocket? = null

    @Volatile
    private var running = false

    fun port(): Int = socket?.let { if (running) it.localPort else 0 } ?: 0

    fun running(): Boolean = running

    /** Start (or reuse) the listener on the given port; answers the port actually bound. */
    @Synchronized
    fun start(wanted: Int): Int {
        if (running && socket != null) return socket!!.localPort
        val created = ServerSocket(wanted, 16, InetAddress.getByName("127.0.0.1"))
        socket = created
        running = true
        Thread({ serve(created) }, "dalvik-host").apply { isDaemon = true }.start()
        return created.localPort
    }

    @Synchronized
    fun stop() {
        running = false
        runCatching { socket?.close() }
        socket = null
    }

    private fun serve(server: ServerSocket) {
        while (running) {
            try {
                val client = server.accept()
                Thread({ handle(client) }, "dalvik-conn").apply { isDaemon = true }.start()
            } catch (error: Exception) {
                if (!running) return
                Log.w(TAG, "dalvik accept: ${error.message}")
            }
        }
    }

    private fun handle(client: Socket) {
        client.use { connection ->
            val input = BufferedInputStream(connection.getInputStream())
            val output = connection.getOutputStream()
            try {
                val requestLine = readLine(input) ?: return
                val parts = requestLine.split(" ")
                val verb = parts[0].uppercase(Locale.ROOT)
                val target = parts.getOrElse(1) { "/" }
                val path = target.substringBefore('?')

                val headers = LinkedHashMap<String, String>()
                var length = 0
                while (true) {
                    val line = readLine(input) ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        val name = line.substring(0, colon).trim().lowercase(Locale.ROOT)
                        val value = line.substring(colon + 1).trim()
                        headers[name] = value
                        if (name == "content-length") length = value.toIntOrNull() ?: 0
                    }
                }
                if (length > MAX_BODY_BYTES) {
                    respondJson(output, 413, JSONObject().put("error", "request body is too large").put("code", 413))
                    return
                }
                val body = ByteArray(length)
                var read = 0
                while (read < length) {
                    val next = input.read(body, read, length - read)
                    if (next < 0) break
                    read += next
                }

                when {
                    verb == "OPTIONS" -> respondEmpty(output, 204)
                    verb == "GET" && path == "/capabilities" -> respondJson(output, 200, capabilities())
                    verb == "GET" && path.startsWith("/stop") -> {
                        stop()
                        respondJson(output, 200, JSONObject().put("stopped", true))
                    }
                    verb == "POST" && path == "/dalvik" -> handleCall(output, String(body, 0, read, StandardCharsets.UTF_8), headers)
                    verb == "GET" && path.startsWith("/image/") -> handleImage(output, path.removePrefix("/image/"))
                    else -> respondJson(
                        output,
                        404,
                        JSONObject().put("error", "no route $verb $path").put("code", 404),
                    )
                }
            } catch (error: Exception) {
                Log.w(TAG, "dalvik request: ${error.message}")
                runCatching {
                    respondJson(
                        output,
                        500,
                        JSONObject().put("error", error.message ?: "request failed").put("code", 500),
                    )
                }
            }
        }
    }

    private fun handleCall(output: OutputStream, raw: String, headers: Map<String, String>) {
        val body = try {
            if (raw.isBlank()) JSONObject() else JSONObject(raw)
        } catch (_: Exception) {
            respondJson(output, 400, JSONObject().put("error", "the request body is not JSON").put("code", 400))
            return
        }
        try {
            val invocation: Invocation = host.call(body, headers)
            val text = when (val answer = invocation.body) {
                is JSONObject -> answer.toString()
                is JSONArray -> answer.toString()
                else -> JSONObject.wrap(answer)?.toString() ?: JSONObject.NULL.toString()
            }
            respondRaw(
                output,
                200,
                "application/json; charset=utf-8",
                text.toByteArray(StandardCharsets.UTF_8),
                if (invocation.extensionId != null) "x-mangayomi-extension-id: ${invocation.extensionId}\r\n" else "",
            )
        } catch (failure: HostFailure) {
            respondJson(output, failure.status, failureJson(failure))
        } catch (error: Exception) {
            respondJson(output, 500, JSONObject().put("error", rootMessage(error)).put("code", 500))
        }
    }

    private fun handleImage(output: OutputStream, id: String) {
        try {
            val image = host.fetchImage(id)
            respondRaw(
                output,
                200,
                image.contentType,
                image.bytes,
                "cache-control: no-store\r\n",
            )
        } catch (failure: HostFailure) {
            respondJson(output, failure.status, failureJson(failure))
        } catch (error: Exception) {
            respondJson(output, 500, JSONObject().put("error", rootMessage(error)).put("code", 500))
        }
    }

    private fun capabilities(): JSONObject =
        JSONObject()
            .put("mangayomiMihonBridge", 1)
            .put("sourceFactory", true)
            .put("preferenceCallbacks", false)
            .put("imageProxy", true)
            .put("videoProxy", false)
            .put("youtubeResolver", false)
            .put("extensionHandles", true)
            .put("platform", "android")
            // WebView logins are handled by the app's own bridge: cookies come back as the Cookie header.
            .put("webviewBridge", false)

    private fun failureJson(failure: HostFailure): JSONObject =
        JSONObject()
            .put("error", failure.message ?: "the extension host refused the call")
            .put("code", failure.code)
            .also { if (failure.loginUrl != null) it.put("loginUrl", failure.loginUrl) }

    private fun respondJson(output: OutputStream, status: Int, body: JSONObject) {
        respondRaw(output, status, "application/json; charset=utf-8", body.toString().toByteArray(StandardCharsets.UTF_8))
    }

    private fun respondEmpty(output: OutputStream, status: Int) {
        output.write("HTTP/1.1 $status ${reason(status)}\r\n".toByteArray(StandardCharsets.UTF_8))
        output.write(CORS.toByteArray(StandardCharsets.UTF_8))
        output.write("\r\n".toByteArray(StandardCharsets.UTF_8))
        output.flush()
    }

    private fun respondRaw(
        output: OutputStream,
        status: Int,
        contentType: String,
        bytes: ByteArray,
        extraHeaders: String = "",
    ) {
        val builder = StringBuilder()
        builder.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n")
        builder.append("content-type: ").append(contentType).append("\r\n")
        builder.append("content-length: ").append(bytes.size).append("\r\n")
        builder.append(CORS)
        builder.append(extraHeaders)
        builder.append("connection: close\r\n\r\n")
        output.write(builder.toString().toByteArray(StandardCharsets.UTF_8))
        output.write(bytes)
        output.flush()
    }

    private fun reason(status: Int): String = when (status) {
        200 -> "OK"
        204 -> "No Content"
        400 -> "Bad Request"
        404 -> "Not Found"
        409 -> "Conflict"
        413 -> "Payload Too Large"
        else -> "Error"
    }

    private fun readLine(input: InputStream): String? {
        val buffer = ByteArrayOutputStream()
        var byteRead: Int
        while (true) {
            byteRead = input.read()
            if (byteRead == -1) break
            if (byteRead == '\n'.code) break
            if (byteRead != '\r'.code) buffer.write(byteRead)
        }
        if (byteRead == -1 && buffer.size() == 0) return null
        return buffer.toString("UTF-8")
    }

    companion object {
        private const val TAG = "HardlyTracking"
        private const val MAX_BODY_BYTES = 96 * 1024 * 1024

        private const val CORS =
            "access-control-allow-origin: *\r\n" +
                "access-control-allow-methods: GET, POST, OPTIONS\r\n" +
                "access-control-allow-headers: content-type, cookie, user-agent, source-base-url, " +
                "x-hardlytracking-cookies, x-hardlytracking-user-agent, x-mangayomi-webview-port, authorization\r\n" +
                "access-control-max-age: 600\r\n"

        @Volatile
        private var instance: DalvikServer? = null

        @JvmStatic
        fun get(context: Context): DalvikServer =
            instance ?: synchronized(this) {
                instance ?: DalvikServer(context.applicationContext).also { instance = it }
            }
    }
}
