package eu.kanade.tachiyomi.source

/** A factory for creating sources at runtime. @since extensions-lib 1.6 */
@Suppress("Unused")
interface SourceFactory {
    fun createSources(): List<Source>
}
