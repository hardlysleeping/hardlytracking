package eu.kanade.tachiyomi.source.online

import eu.kanade.tachiyomi.network.GET
import eu.kanade.tachiyomi.network.HttpException
import eu.kanade.tachiyomi.network.NetworkHelper
import eu.kanade.tachiyomi.network.asObservableSuccess
import eu.kanade.tachiyomi.network.awaitSuccess
import eu.kanade.tachiyomi.source.CatalogueSource
import eu.kanade.tachiyomi.source.awaitSingle
import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.model.SMangaUpdate
import okhttp3.Headers
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import rx.Observable
import uy.kohesive.injekt.injectLazy
import java.net.URI
import java.net.URISyntaxException
import java.security.MessageDigest

/**
 * A website source. The real body of the class extensions-lib 1.6 only stubs; adapted from
 * Mihon's source-api (Apache-2.0) and Suwayomi-Server (MPL-2.0), with the deprecated RxJava
 * fetchers kept so sources written for either style link and run.
 */
@Suppress("UNUSED", "UnusedReceiverParameter", "DEPRECATION")
abstract class HttpSource : CatalogueSource {

    /** Network service, injected from the host's Injekt scope. */
    protected val network: NetworkHelper by injectLazy()

    /** Base url of the website without the trailing slash, like: http://mysite.com */
    abstract val baseUrl: String

    open fun getHomeUrl(): String = baseUrl

    /** Version id used to generate the source id. */
    open val versionId: Int = 1

    /**
     * First 16 hex chars (64 bits) of the MD5 of `"${name.lowercase()}/$lang/$versionId"`, sign
     * bit cleared. @since extensions-lib 1.5
     */
    override val id: Long by lazy { generateId(name, lang, versionId) }

    /** Headers used for requests. */
    val headers: Headers by lazy { headersBuilder().build() }

    /** Default network client for doing requests. */
    open val client: OkHttpClient get() = network.client

    protected fun generateId(name: String, lang: String, versionId: Int): Long {
        val key = "${name.lowercase()}/$lang/$versionId"
        val bytes = MessageDigest.getInstance("MD5").digest(key.toByteArray())
        return (0..7).map { bytes[it].toLong() and 0xff shl 8 * (7 - it) }.reduce(Long::or) and Long.MAX_VALUE
    }

    protected open fun headersBuilder(): Headers.Builder =
        Headers.Builder().apply { add("User-Agent", network.defaultUserAgentProvider()) }

    override fun toString(): String = "$name (${lang.uppercase()})"

    // ---------- popular ----------

    override fun fetchPopularManga(page: Int): Observable<MangasPage> =
        client.newCall(popularMangaRequest(page)).asObservableSuccess().map { response ->
            response.use { popularMangaParse(it) }
        }

    protected open fun popularMangaRequest(page: Int): Request = throw UnsupportedOperationException()
    protected open fun popularMangaParse(response: Response): MangasPage = throw UnsupportedOperationException()

    // ---------- search ----------

    override fun fetchSearchManga(page: Int, query: String, filters: FilterList): Observable<MangasPage> =
        client.newCall(searchMangaRequest(page, query, filters)).asObservableSuccess().map { response ->
            response.use { searchMangaParse(it) }
        }

    protected open fun searchMangaRequest(page: Int, query: String, filters: FilterList): Request =
        throw UnsupportedOperationException()

    protected open fun searchMangaParse(response: Response): MangasPage = throw UnsupportedOperationException()

    // ---------- latest ----------

    override fun fetchLatestUpdates(page: Int): Observable<MangasPage> =
        client.newCall(latestUpdatesRequest(page)).asObservableSuccess().map { response ->
            response.use { latestUpdatesParse(it) }
        }

    protected open fun latestUpdatesRequest(page: Int): Request = throw UnsupportedOperationException()
    protected open fun latestUpdatesParse(response: Response): MangasPage = throw UnsupportedOperationException()

    // ---------- details / chapters ----------

    override fun fetchMangaDetails(manga: SManga): Observable<SManga> =
        client.newCall(mangaDetailsRequest(manga)).asObservableSuccess().map { response ->
            response.use { mangaDetailsParse(it).apply { initialized = true } }
        }

    open fun mangaDetailsRequest(manga: SManga): Request = GET(baseUrl + manga.url, headers)
    protected open fun mangaDetailsParse(response: Response): SManga = throw UnsupportedOperationException()

    override fun fetchChapterList(manga: SManga): Observable<List<SChapter>> =
        client.newCall(chapterListRequest(manga)).asObservableSuccess().map { response ->
            response.use { chapterListParse(it) }
        }

    protected open fun chapterListRequest(manga: SManga): Request = GET(baseUrl + manga.url, headers)
    protected open fun chapterListParse(response: Response): List<SChapter> = throw UnsupportedOperationException()

    // ---------- pages / images ----------

    override fun fetchPageList(chapter: SChapter): Observable<List<Page>> =
        client.newCall(pageListRequest(chapter)).asObservableSuccess().map { response ->
            response.use { pageListParse(it) }
        }

    protected open fun pageListRequest(chapter: SChapter): Request = GET(baseUrl + chapter.url, headers)
    protected open fun pageListParse(response: Response): List<Page> = throw UnsupportedOperationException()

    open fun fetchImageUrl(page: Page): Observable<String> =
        client.newCall(imageUrlRequest(page)).asObservableSuccess().map { response ->
            response.use { imageUrlParse(it) }
        }

    /** Called by the host only when [Page.imageUrl] is null. @since tachiyomix 1.6 */
    open suspend fun getImageUrl(page: Page): String = fetchImageUrl(page).awaitSingle()

    protected open fun imageUrlRequest(page: Page): Request = GET(page.url, headers)
    protected open fun imageUrlParse(response: Response): String = throw UnsupportedOperationException()

    /** The request for a page's image; override to send different headers or a POST. */
    protected open fun imageRequest(page: Page): Request = GET(page.imageUrl!!, headers)

    /** Fetch a page's image through the source's own request. Used by the host's image proxy. */
    suspend fun getImage(page: Page): Response = client.newCall(imageRequest(page)).awaitSuccess()

    // ---------- url helpers ----------

    fun SChapter.setUrlWithoutDomain(url: String) {
        this.url = getUrlWithoutDomain(url)
    }

    fun SManga.setUrlWithoutDomain(url: String) {
        this.url = getUrlWithoutDomain(url)
    }

    private fun getUrlWithoutDomain(orig: String): String =
        try {
            val uri = URI(orig.replace(" ", "%20"))
            var out = uri.path
            if (uri.query != null) out += "?" + uri.query
            if (uri.fragment != null) out += "#" + uri.fragment
            out
        } catch (_: URISyntaxException) {
            orig
        }

    /** @since extensions-lib 1.4 */
    open fun getMangaUrl(manga: SManga): String = mangaDetailsRequest(manga).url.toString()

    /** @since extensions-lib 1.4 */
    open fun getChapterUrl(chapter: SChapter): String = pageListRequest(chapter).url.toString()

    open fun prepareNewChapter(chapter: SChapter, manga: SManga) {}
}
