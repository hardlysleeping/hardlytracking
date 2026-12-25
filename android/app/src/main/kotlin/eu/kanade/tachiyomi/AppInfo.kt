package eu.kanade.tachiyomi

/**
 * Host application identity an extension may echo in its User-Agent.
 * Adapted from Mihon (Apache-2.0).
 */
@Suppress("Unused")
object AppInfo {
    private const val VERSION_NAME = "HardlyTracking"

    /**
     * Extensions call these through `AppInfo.INSTANCE` (Kotlin object access), so they must be
     * instance methods: `@JvmStatic` alone would leave the bytecode call to a static method
     * dangling (MangaDex 1.6 invokes `INSTANCE.getVersionName()`).
     *
     * @since extension-lib 1.3
     */
    fun getVersionCode(): Int = 1

    /** @since extension-lib 1.3 */
    fun getVersionName(): String = VERSION_NAME
}
