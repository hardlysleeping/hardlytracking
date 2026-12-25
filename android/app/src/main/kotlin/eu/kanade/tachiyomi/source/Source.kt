package eu.kanade.tachiyomi.source

import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.model.SMangaUpdate
import rx.Observable

/**
 * The extension API a Mihon/Tachiyomi APK is compiled against (extensions-lib 1.6).
 *
 * Adapted from keiyoushi/extensions-lib (Apache-2.0) and Mihon's source-api (Apache-2.0). The
 * published extensions-lib jar only contains stubs (`throw Exception("Stub!")`); the host app is
 * what supplies the real bodies, exactly as Mihon and Suwayomi do. Signatures here must stay
 * binary-identical to the 1.6 stub, because extension bytecode links against them by name.
 */
@Suppress("Unused")
interface Source {
    /** ID for the source. Must be unique. */
    val id: Long

    /** Name of the source. */
    val name: String

    /** Language of the source when it is a catalogue source; empty otherwise. */
    val lang: String
        get() = ""

    /** Whether the source has support for latest updates. */
    val supportsLatest: Boolean

    /** Returns the list of filters for the source. */
    fun getFilterList(): FilterList = FilterList()

    /** @since tachiyomix 1.6 */
    suspend fun getPopularManga(page: Int): MangasPage

    /** @since tachiyomix 1.6 */
    suspend fun getLatestUpdates(page: Int): MangasPage

    /** @since tachiyomix 1.6 */
    suspend fun getSearchManga(page: Int, query: String, filters: FilterList): MangasPage

    /** @since tachiyomix 1.6 */
    suspend fun getMangaUpdate(
        manga: SManga,
        chapters: List<SChapter>,
        fetchDetails: Boolean,
        fetchChapters: Boolean,
    ): SMangaUpdate

    /** @since tachiyomix 1.6 */
    suspend fun getPageList(chapter: SChapter): List<Page>

    // Deprecated RxJava API kept so extensions compiled against older signatures still link.
    @Deprecated("Use the suspend API instead", ReplaceWith("getPopularManga"))
    fun fetchPopularManga(page: Int): Observable<MangasPage> = throw UnsupportedOperationException()

    @Deprecated("Use the suspend API instead", ReplaceWith("getSearchManga"))
    fun fetchSearchManga(page: Int, query: String, filters: FilterList): Observable<MangasPage> =
        throw UnsupportedOperationException()

    @Deprecated("Use the suspend API instead", ReplaceWith("getLatestUpdates"))
    fun fetchLatestUpdates(page: Int): Observable<MangasPage> = throw UnsupportedOperationException()

    @Deprecated("Use the combined suspend API instead", ReplaceWith("getMangaUpdate"))
    fun fetchMangaDetails(manga: SManga): Observable<SManga> = throw UnsupportedOperationException()

    @Deprecated("Use the combined suspend API instead", ReplaceWith("getMangaUpdate"))
    fun fetchChapterList(manga: SManga): Observable<List<SChapter>> = throw UnsupportedOperationException()

    @Deprecated("Use the suspend API instead", ReplaceWith("getPageList"))
    fun fetchPageList(chapter: SChapter): Observable<List<Page>> = throw UnsupportedOperationException()
}
