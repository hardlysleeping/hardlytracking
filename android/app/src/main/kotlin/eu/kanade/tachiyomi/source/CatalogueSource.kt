package eu.kanade.tachiyomi.source

import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.model.SMangaUpdate
import kotlinx.coroutines.async
import kotlinx.coroutines.supervisorScope
import rx.Observable

/**
 * A source whose titles can be browsed and searched.
 *
 * Adapted from Mihon's source-api (Apache-2.0). The suspend methods have defaults that bridge to
 * the deprecated `fetch*` Observable methods, so an extension that only implements those still
 * answers, while a 1.6 extension overrides the suspend methods directly.
 */
@Suppress("Unused")
interface CatalogueSource : Source {
    /** An ISO 639-1 compliant language code (two letters in lower case). */
    override val lang: String

    @Suppress("DEPRECATION")
    override suspend fun getPopularManga(page: Int): MangasPage = fetchPopularManga(page).awaitSingle()

    @Suppress("DEPRECATION")
    override suspend fun getLatestUpdates(page: Int): MangasPage = fetchLatestUpdates(page).awaitSingle()

    @Suppress("DEPRECATION")
    override suspend fun getSearchManga(page: Int, query: String, filters: FilterList): MangasPage =
        fetchSearchManga(page, query, filters).awaitSingle()

    @Suppress("DEPRECATION")
    override suspend fun getMangaUpdate(
        manga: SManga,
        chapters: List<SChapter>,
        fetchDetails: Boolean,
        fetchChapters: Boolean,
    ): SMangaUpdate =
        supervisorScope {
            val details = if (fetchDetails) async { fetchMangaDetails(manga).awaitSingle() } else null
            val list = if (fetchChapters) async { fetchChapterList(manga).awaitSingle() } else null
            SMangaUpdate(details?.await() ?: manga, list?.await() ?: chapters)
        }

    @Suppress("DEPRECATION")
    override suspend fun getPageList(chapter: SChapter): List<Page> = fetchPageList(chapter).awaitSingle()
}

@Suppress("DEPRECATION")
suspend fun <T : Any> Observable<T>.awaitSingle(): T = toBlocking().single()
