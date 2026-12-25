package ing.hardlysleep.hardlytracking.extensions

import android.app.Application
import android.content.Context
import android.net.Uri
import android.util.Base64
import android.util.Log
import androidx.preference.EditTextPreference
import androidx.preference.ListPreference
import androidx.preference.MultiSelectListPreference
import androidx.preference.Preference
import androidx.preference.PreferenceManager
import androidx.preference.TwoStatePreference
import eu.kanade.tachiyomi.network.HttpException
import eu.kanade.tachiyomi.network.NetworkHelper
import eu.kanade.tachiyomi.network.awaitSuccess
import eu.kanade.tachiyomi.source.CatalogueSource
import eu.kanade.tachiyomi.source.ConfigurableSource
import eu.kanade.tachiyomi.source.Source
import eu.kanade.tachiyomi.source.model.Filter
import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.online.HttpSource
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** A refusal with an HTTP status and the JSON `{error, code}` body the `/dalvik` client reads. */
class HostFailure(val status: Int, val code: Int, message: String, val loginUrl: String? = null) : Exception(message)

/** The answer to one `/dalvik` call; [extensionId] rides back as `x-mangayomi-extension-id`. */
class Invocation(val body: Any, val extensionId: String?)

class ImageResult(val bytes: ByteArray, val contentType: String)

/**
 * The Android extension host: loads Mihon-family extension APKs with ART and answers the same
 * `/dalvik` protocol M-Extension-Server speaks.
 *
 * One instance per app process. Loaded extensions are keyed by the SHA-256 of their APK bytes —
 * the `extensionId` every call names — and their sources are the live instances that serve
 * `/dalvik` calls until the process dies.
 */
class MihonHost private constructor(context: Context) {

    private val app: Application
    private val context: Context
    private val network: NetworkHelper
    private val images: ImageBroker
    private val lock = Any()

    @Volatile
    private var scanned = false
    private val byPackage = LinkedHashMap<String, LoadedExtension>()
    private val byId = HashMap<String, LoadedExtension>()

    init {
        val application = context.applicationContext
        app = application as? Application
            ?: throw IllegalStateException("the extension host needs an Application context")
        this.context = app
        network = NetworkHelper(app)
        images = ImageBroker(network)
        // Extensions resolve Application/Context/NetworkHelper/Json through Injekt while they initialise.
        MihonInjekt.ensure(app, network)
    }

    // ------------------------------------------------------------------ extensions

    private fun ensureScanned() {
        if (scanned) return
        synchronized(lock) {
            if (scanned) return
            for (ext in MihonExtensionLoader.loadAll(context)) register(ext)
            scanned = true
        }
    }

    private fun register(ext: LoadedExtension) {
        byPackage[ext.packageName] = ext
        val stale = byId.entries.filter { it.value.packageName == ext.packageName }.map { it.key }
        for (key in stale) byId.remove(key)
        byId[ext.extensionId] = ext
    }

    private fun install(bytes: ByteArray): LoadedExtension {
        val ext = MihonExtensionLoader.install(context, bytes)
        synchronized(lock) { register(ext) }
        return ext
    }

    private fun extension(extensionId: String): LoadedExtension {
        ensureScanned()
        return synchronized(lock) { byId[extensionId] }
            ?: throw HostFailure(
                409,
                409,
                "Extension handle $extensionId is no longer loaded; resend the APK",
            )
    }

    private fun resolveExtension(body: JSONObject, sourceId: String): LoadedExtension {
        val id = body.str("extensionId")
        if (id.isNotEmpty()) return extension(id)
        ensureScanned()
        synchronized(lock) {
            if (sourceId.isNotEmpty()) {
                val matches = byPackage.values.filter { ext -> ext.sources.any { it.id.toString() == sourceId } }
                if (matches.size == 1) return matches.first()
                if (matches.isNotEmpty()) {
                    throw HostFailure(500, 500, "source $sourceId belongs to more than one extension; name its extensionId")
                }
            }
            if (byPackage.size == 1) return byPackage.values.first()
        }
        throw HostFailure(500, 500, "Unknown source: $sourceId")
    }

    private fun sourceFor(ext: LoadedExtension, sourceId: String): Source {
        if (sourceId.isEmpty()) throw HostFailure(500, 500, "sourceId is required")
        return ext.sources.firstOrNull { it.id.toString() == sourceId }
            ?: throw HostFailure(500, 500, "Unknown source: $sourceId")
    }

    // ------------------------------------------------------------------ protocol

    fun call(body: JSONObject, headers: Map<String, String>): Invocation {
        val method = body.str("method")
        return protect {
            if (method == "sourcesManga") {
                val data = body.str("data")
                if (data.isNotEmpty()) {
                    val bytes = try {
                        Base64.decode(data, Base64.DEFAULT)
                    } catch (_: IllegalArgumentException) {
                        throw HostFailure(400, 400, "the APK is not valid base64")
                    }
                    val ext = install(bytes)
                    return@protect Invocation(sourcesJson(listOf(ext)), ext.extensionId)
                }
                ensureScanned()
                val all = synchronized(lock) { byPackage.values.toList() }
                return@protect Invocation(sourcesJson(all), null)
            }
            val sourceId = body.str("sourceId")
            val ext = resolveExtension(body, sourceId)
            val source = sourceFor(ext, sourceId)
            val result: Any = runBlocking {
                withTimeout(100_000L) { execute(method, body, headers, source, ext) }
            }
            Invocation(result, null)
        }
    }

    private suspend fun execute(
        method: String,
        body: JSONObject,
        headers: Map<String, String>,
        source: Source,
        ext: LoadedExtension,
    ): Any {
        applyAuth(headers, source)
        applyPreferences(source, body)
        return when (method) {
            "supportLatestManga" -> source.supportsLatest
            "filtersManga" -> dumpFilters(source.getFilterList())
            "headersManga" -> headersJson(source)
            "preferencesManga" -> preferencesJson(source)
            "setPreferenceManga" -> {
                applyPreferences(source, body)
                JSONObject().put("applied", true)
            }
            "getPopularManga" -> mangasPageJson(source.getPopularManga(body.optInt("page", 1)))
            "getLatestManga" -> mangasPageJson(source.getLatestUpdates(body.optInt("page", 1)))
            "getSearchManga" -> {
                val filters = source.getFilterList()
                applyFilterChanges(filters, body.optJSONArray("filterList"))
                mangasPageJson(
                    source.getSearchManga(
                        body.optInt("page", 1),
                        body.str("search"),
                        filters,
                    ),
                )
            }
            "getDetailsManga" -> {
                val manga = mangaFrom(body.optJSONObject("mangaData"))
                val update = source.getMangaUpdate(manga, emptyList(), fetchDetails = true, fetchChapters = false)
                mangaJson(update.manga)
            }
            "getChapterList" -> {
                val manga = mangaFrom(body.optJSONObject("mangaData"))
                val update = source.getMangaUpdate(manga, emptyList(), fetchDetails = false, fetchChapters = true)
                chaptersJson(update.chapters)
            }
            "getPageList" -> {
                val chapter = chapterFrom(body.optJSONObject("chapterData"))
                pagesJson(source, source.getPageList(chapter))
            }
            else -> throw HostFailure(500, 500, "Unknown method: $method")
        }
    }

    fun fetchImage(id: String): ImageResult =
        protect { runBlocking { withTimeout(60_000L) { images.fetch(id) } } }

    private fun <T> protect(block: () -> T): T {
        try {
            return block()
        } catch (error: HostFailure) {
            throw error
        } catch (error: HttpException) {
            if (error.code == 401 || error.code == 403) {
                throw HostFailure(error.code, error.code, error.message ?: "HTTP error ${error.code}")
            }
            throw HostFailure(500, 500, error.message ?: "HTTP error ${error.code}")
        } catch (error: TimeoutCancellationException) {
            throw HostFailure(500, 500, "the source did not answer in time")
        } catch (error: Throwable) {
            throw HostFailure(500, 500, rootMessage(error))
        }
    }

    // ------------------------------------------------------------------ auth + preferences

    private fun applyAuth(headers: Map<String, String>, source: Source) {
        val cookie = headers["x-hardlytracking-cookies"]?.takeIf { it.isNotBlank() }
            ?: headers["cookie"]?.takeIf { it.isNotBlank() }
        if (cookie != null) {
            val host = headers["source-base-url"]?.let { hostOf(it) }
                ?: (source as? HttpSource)?.let { runCatching { hostOf(it.baseUrl) }.getOrNull() }
            if (host != null) network.addCookies(host, cookie)
        }
        val userAgent = headers["x-hardlytracking-user-agent"]?.takeIf { it.isNotBlank() }
            ?: headers["user-agent"]?.takeIf { it.isNotBlank() }
        if (userAgent != null && !userAgent.startsWith("Dart/")) network.setUserAgent(userAgent)
    }

    private fun hostOf(url: String): String? = runCatching { Uri.parse(url).host }.getOrNull()?.takeIf { it.isNotBlank() }

    /**
     * Apply the settings the app rides on every call to the source's own store.
     *
     * The wire shape is the runtime's: one entry per field, typed by its nested object. A
     * list selection arrives as `{valueIndex, entryValues}`, so the stored value is the entry's
     * value (what Android's ListPreference persists), not the index.
     */
    private fun applyPreferences(source: Source, body: JSONObject) {
        val prefs = body.optJSONArray("preferences") ?: return
        if (prefs.length() == 0) return
        val editor = context.getSharedPreferences("source_${source.id}", Context.MODE_PRIVATE).edit()
        var changed = false
        for (i in 0 until prefs.length()) {
            val entry = prefs.optJSONObject(i) ?: continue
            val key = entry.str("key")
            if (key.isEmpty() || key == "__mangayomi_bridge_context__") continue

            val text = entry.optJSONObject("editTextPreference")
            if (text != null) {
                if (text.has("value")) {
                    editor.putString(key, text.str("value"))
                    changed = true
                }
                continue
            }
            val toggle = entry.optJSONObject("switchPreferenceCompat") ?: entry.optJSONObject("checkBoxPreference")
            if (toggle != null) {
                editor.putBoolean(key, toggle.optBoolean("value", false))
                changed = true
                continue
            }
            val list = entry.optJSONObject("listPreference")
            if (list != null) {
                val values = list.optJSONArray("entryValues")
                val index = list.optInt("valueIndex", 0)
                val value = if (values != null && index >= 0 && index < values.length()) values.optString(index) else index.toString()
                editor.putString(key, value)
                changed = true
                continue
            }
            val multi = entry.optJSONObject("multiSelectListPreference")
            if (multi != null) {
                val values = multi.optJSONArray("values")
                val set = HashSet<String>()
                if (values != null) for (j in 0 until values.length()) set.add(values.optString(j))
                editor.putStringSet(key, set)
                changed = true
            }
        }
        if (changed) editor.apply()
    }

    private fun preferencesJson(source: Source): Any {
        if (source !is ConfigurableSource) return JSONArray()
        val manager = PreferenceManager(context)
        manager.sharedPreferencesName = "source_${source.id}"
        val screen = manager.createPreferenceScreen(context)
        source.setupPreferenceScreen(screen)
        val out = JSONArray()
        for (i in 0 until screen.preferenceCount) {
            val pref = screen.getPreference(i)
            val key = pref.key ?: continue
            val title = pref.title?.toString() ?: key
            when (pref) {
                is EditTextPreference -> out.put(
                    JSONObject().put("key", key).put(
                        "editTextPreference",
                        common(pref, title).put("value", pref.text ?: ""),
                    ),
                )
                is ListPreference -> {
                    val entries = pref.entries?.map { it.toString() } ?: emptyList()
                    val values = pref.entryValues?.map { it.toString() } ?: emptyList()
                    val index = pref.findIndexOfValue(pref.value)
                    out.put(
                        JSONObject().put("key", key).put(
                            "listPreference",
                            common(pref, title)
                                .put("entries", stringArray(entries))
                                .put("entryValues", stringArray(values))
                                .put("valueIndex", if (index < 0) 0 else index),
                        ),
                    )
                }
                is MultiSelectListPreference -> {
                    val entries = pref.entries?.map { it.toString() } ?: emptyList()
                    val values = pref.entryValues?.map { it.toString() } ?: emptyList()
                    out.put(
                        JSONObject().put("key", key).put(
                            "multiSelectListPreference",
                            common(pref, title)
                                .put("entries", stringArray(entries))
                                .put("entryValues", stringArray(values))
                                .put("values", stringArray(pref.values?.toList() ?: emptyList())),
                        ),
                    )
                }
                is TwoStatePreference -> out.put(
                    JSONObject().put("key", key).put(
                        "switchPreferenceCompat",
                        common(pref, title).put("value", pref.isChecked),
                    ),
                )
            }
        }
        return out
    }

    private fun common(pref: Preference, title: String): JSONObject =
        JSONObject().put("title", title).also { obj -> pref.summary?.let { obj.put("summary", it.toString()) } }

    // ------------------------------------------------------------------ json shaping

    private fun sourcesJson(extensions: List<LoadedExtension>): JSONArray {
        val out = JSONArray()
        for (ext in extensions) {
            for (source in ext.sources) {
                val baseUrl: Any = (source as? HttpSource)?.let { runCatching { it.baseUrl }.getOrNull() } ?: JSONObject.NULL
                out.put(
                    JSONObject()
                        .put("id", source.id.toString())
                        .put("name", source.name)
                        .put("lang", (source as? CatalogueSource)?.lang ?: "")
                        .put("baseUrl", baseUrl),
                )
            }
        }
        return out
    }

    private fun dumpFilters(list: FilterList): JSONArray {
        val out = JSONArray()
        for (filter in list) out.put(dumpFilter(filter))
        return out
    }

    @Suppress("UNCHECKED_CAST")
    private fun dumpFilter(filter: Filter<*>): JSONObject = when (filter) {
        // The host serialises headers and separators as `{name}` with no state: the client reads
        // a state-less object as a label. (M-Extension-Server does the same.)
        is Filter.Header, is Filter.Separator -> JSONObject().put("name", filter.name)
        is Filter.CheckBox -> JSONObject().put("name", filter.name).put("state", filter.state)
        is Filter.Text -> JSONObject().put("name", filter.name).put("state", filter.state)
        is Filter.TriState -> JSONObject().put("name", filter.name).put("state", filter.state)
        is Filter.Select<*> -> JSONObject()
            .put("name", filter.name)
            .put("state", filter.state)
            .put("values", stringArray(filter.values.map { it.toString() }))
        is Filter.Sort -> {
            val state = filter.state
            val stateJson: Any = if (state == null) {
                JSONObject.NULL
            } else {
                JSONObject().put("index", state.index).put("ascending", state.ascending)
            }
            JSONObject()
                .put("name", filter.name)
                .put("state", stateJson)
                .put("values", stringArray(filter.values.toList()))
        }
        is Filter.Group<*> -> {
            val children = JSONArray()
            (filter.state as? List<*>)?.forEach { child ->
                (child as? Filter<*>)?.let { children.put(dumpFilter(it)) }
            }
            JSONObject().put("name", filter.name).put("state", children)
        }
        else -> JSONObject().put("name", filter.name)
    }

    private fun applyFilterChanges(list: FilterList, changes: JSONArray?) {
        if (changes == null) return
        for (i in 0 until changes.length()) {
            val change = changes.optJSONObject(i) ?: continue
            val name = change.str("name")
            when (change.str("type")) {
                "group" -> {
                    val group = list.firstOrNull { it is Filter.Group<*> && it.name == name } as? Filter.Group<*> ?: continue
                    val children = group.state as? List<*> ?: continue
                    val state = change.optJSONArray("stateList") ?: continue
                    for (j in 0 until state.length()) {
                        val childChange = state.optJSONObject(j) ?: continue
                        val targets = children.mapNotNull { it as? Filter<*> }.filter { it.name == childChange.str("name") }
                        applyFilterChange(targets, childChange)
                    }
                }
                "checkbox" -> {
                    // Quirk of dalvikChanges: a top-level checkbox arrives as a one-entry stateList.
                    val listState = change.optJSONArray("stateList")
                    val value = if (listState != null && listState.length() > 0) {
                        listState.optJSONObject(0)?.optBoolean("stateBoolean", false) ?: false
                    } else {
                        change.optBoolean("stateBoolean", false)
                    }
                    for (filter in list) {
                        if (filter is Filter.CheckBox && filter.name == name) filter.state = value
                    }
                }
                else -> applyFilterChange(list.filter { it.name == name }, change)
            }
        }
    }

    private fun applyFilterChange(targets: List<Filter<*>>, change: JSONObject) {
        val type = change.str("type")
        for (filter in targets) {
            when (type) {
                "select" -> if (filter is Filter.Select<*>) filter.state = change.optInt("stateInt", filter.state)
                "tristate" -> if (filter is Filter.TriState) filter.state = change.optInt("stateInt", filter.state)
                "text" -> if (filter is Filter.Text) filter.state = change.str("stateString", filter.state)
                "checkbox" -> if (filter is Filter.CheckBox) filter.state = change.optBoolean("stateBoolean", false)
                "sort" -> if (filter is Filter.Sort) {
                    val sort = change.optJSONObject("stateSort")
                    if (sort != null) {
                        filter.state = Filter.Sort.Selection(
                            sort.optInt("index", 0),
                            sort.optBoolean("ascending", true),
                        )
                    }
                }
            }
        }
    }

    private fun mangaFrom(data: JSONObject?): SManga {
        val manga = SManga.create()
        manga.url = data?.str("url") ?: ""
        manga.title = data?.str("title") ?: ""
        manga.initialized = data?.takeIf { it.hasValue("initialized") }?.optBoolean("initialized", true) ?: true
        return manga
    }

    private fun chapterFrom(data: JSONObject?): SChapter {
        val chapter = SChapter.create()
        chapter.url = data?.str("url") ?: ""
        chapter.name = data?.str("name") ?: ""
        return chapter
    }

    private fun mangasPageJson(page: MangasPage): JSONObject {
        val mangas = JSONArray()
        for (manga in page.mangas) mangas.put(mangaJson(manga))
        return JSONObject().put("mangas", mangas).put("hasNextPage", page.hasNextPage)
    }

    private fun mangaJson(manga: SManga): JSONObject =
        JSONObject()
            .put("url", manga.url)
            .put("title", manga.title)
            .putNullable("artist", manga.artist)
            .putNullable("author", manga.author)
            .putNullable("description", manga.description)
            .putNullable("genre", manga.genre)
            .put("status", manga.status)
            .putNullable("thumbnail_url", manga.thumbnail_url)
            .put("initialized", manga.initialized)

    private fun chaptersJson(chapters: List<SChapter>): JSONArray {
        val out = JSONArray()
        for (chapter in chapters) {
            out.put(
                JSONObject()
                    .put("url", chapter.url)
                    .put("name", chapter.name)
                    .put("date_upload", chapter.date_upload)
                    .put("chapter_number", chapter.chapter_number.toDouble())
                    .putNullable("scanlator", chapter.scanlator),
            )
        }
        return out
    }

    private suspend fun pagesJson(source: Source, pages: List<Page>): JSONArray {
        val out = JSONArray()
        pages.forEachIndexed { position, page ->
            val imageUrl = page.imageUrl
                ?: if (source is HttpSource) source.getImageUrl(page) else null
            if (imageUrl.isNullOrEmpty()) {
                throw HostFailure(500, 500, "page $position came back without an image address")
            }
            page.imageUrl = imageUrl
            val minted = images.mint(source, page)
            out.put(
                JSONObject()
                    .put("index", page.index)
                    // Not an image address: the client only reads `imageUrl`, this is the page's own url.
                    .put("url", page.url)
                    .put("imageUrl", minted)
                    .put("headers", JSONObject.NULL),
            )
        }
        return out
    }

    private fun headersJson(source: Source): JSONObject {
        val out = JSONObject()
        // Not swallowed: an empty header object is a valid answer, so a failure building the
        // headers must surface as an error instead of masquerading as "the source sends none".
        if (source is HttpSource) {
            val headers = source.headers
            for (i in 0 until headers.size) out.put(headers.name(i), headers.value(i))
        }
        return out
    }

    // ------------------------------------------------------------------ images

    /**
     * Pages minted as `/image/<uuid>`. The proxy fetches each image with the source's own request
     * (`HttpSource.getImage` honours `imageRequest` overrides such as Referer or POST), so a page
     * row never has to carry headers the reader's `<img>` cannot send.
     */
    private class ImageBroker(private val network: NetworkHelper) {
        private data class Entry(val source: Source, val page: Page, val at: Long)

        private val entries = LinkedHashMap<String, Entry>()

        fun mint(source: Source, page: Page): String {
            val id = UUID.randomUUID().toString()
            synchronized(entries) {
                entries[id] = Entry(source, page, System.currentTimeMillis())
                if (entries.size > 3000) {
                    val cutoff = System.currentTimeMillis() - 15 * 60_000L
                    val iterator = entries.entries.iterator()
                    while (iterator.hasNext()) {
                        val next = iterator.next()
                        if (next.value.at < cutoff) iterator.remove() else break
                    }
                    while (entries.size > 4000) {
                        val first = entries.keys.first()
                        entries.remove(first)
                    }
                }
            }
            return "/image/$id"
        }

        suspend fun fetch(id: String): ImageResult {
            val entry = synchronized(entries) { entries[id] }
                ?: throw HostFailure(404, 404, "no such image: $id")
            val page = entry.page
            val response = if (entry.source is HttpSource) {
                entry.source.getImage(page)
            } else {
                val url = page.imageUrl ?: throw HostFailure(404, 404, "the page has no image address")
                network.client.newCall(
                    Request.Builder()
                        .url(url)
                        .header("User-Agent", network.defaultUserAgentProvider())
                        .build(),
                ).awaitSuccess()
            }
            response.use { answer ->
                val type = answer.header("Content-Type") ?: "image/jpeg"
                return ImageResult(answer.body.bytes(), type)
            }
        }
    }

    companion object {
        private const val TAG = "MihonHost"

        @Volatile
        private var instance: MihonHost? = null

        @JvmStatic
        fun get(context: Context): MihonHost =
            instance ?: synchronized(this) {
                instance ?: MihonHost(context.applicationContext).also { instance = it }
            }
    }
}

// ---------------------------------------------------------------------- small JSON helpers

private fun JSONObject.hasValue(key: String): Boolean = has(key) && !isNull(key)

private fun JSONObject.str(key: String, fallback: String = ""): String =
    if (hasValue(key)) optString(key, fallback) else fallback

private fun JSONObject.putNullable(key: String, value: Any?): JSONObject = put(key, value ?: JSONObject.NULL)

private fun stringArray(values: List<String>): JSONArray {
    val out = JSONArray()
    for (value in values) out.put(value)
    return out
}
