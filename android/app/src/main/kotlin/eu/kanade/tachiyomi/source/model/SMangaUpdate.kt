package eu.kanade.tachiyomi.source.model

/** @since tachiyomix 1.6 */
class SMangaUpdate(val manga: SManga, val chapters: List<SChapter>)

/** @since extensions-lib 1.4 */
enum class UpdateStrategy {
    ALWAYS_UPDATE,
    ONLY_FETCH_ONCE,
}
