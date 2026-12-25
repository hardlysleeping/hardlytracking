package ing.hardlysleep.hardlytracking.extensions

import android.os.Build
import dalvik.system.DelegateLastClassLoader
import dalvik.system.PathClassLoader
import java.net.URL
import java.util.Collections
import java.util.Enumeration

/**
 * Port of Mihon's `DelegateLastClassLoaderCompat` (Apache-2.0, mihonapp/mihon
 * `mihon/data/dalvik/DelegateLastClassLoaderCompat.kt`).
 *
 * The class loader looks up classes like [DelegateLastClassLoader]: boot class loader first (so
 * Android framework classes always win), then the extension APK's own dex (so an extension's
 * copy of an API class beats a host copy), then the host app's loader (the real source-api
 * implementations, OkHttp, kotlinx.serialization, ...).
 *
 * On Android 17+ (API 37) the framework loader is used: ART recognises the built-in loader and
 * maps app images compiled for the app's class loader chain. Below 17 a private PathClassLoader
 * subclass gives the same lookup order.
 */
private const val SDK_ANDROID_17 = 37

fun delegateLastClassLoader(dexPath: String, librarySearchPath: String?, parent: ClassLoader): ClassLoader =
    if (Build.VERSION.SDK_INT >= SDK_ANDROID_17) {
        DelegateLastClassLoader(dexPath, librarySearchPath, parent)
    } else {
        DelegateLastPathClassLoader(dexPath, librarySearchPath, parent)
    }

private class DelegateLastPathClassLoader(
    dexPath: String,
    librarySearchPath: String?,
    parent: ClassLoader,
) : PathClassLoader(dexPath, librarySearchPath, parent) {

    private val bootClassLoader: ClassLoader? = Any::class.java.classLoader

    override fun loadClass(name: String?, resolve: Boolean): Class<*> {
        findLoadedClass(name)?.let { return it }

        val boot = bootClassLoader
        if (boot != null) {
            try {
                return boot.loadClass(name)
            } catch (_: ClassNotFoundException) {
            }
        }

        val fromSelf = try {
            return findClass(name)
        } catch (e: ClassNotFoundException) {
            e
        }

        return try {
            parent.loadClass(name)
        } catch (_: ClassNotFoundException) {
            throw fromSelf
        }
    }

    override fun getResource(name: String?): URL? =
        bootClassLoader?.getResource(name) ?: findResource(name) ?: parent?.getResource(name)

    override fun getResources(name: String?): Enumeration<URL> {
        val resources = ArrayList<URL>()
        bootClassLoader?.getResources(name)?.let { resources.addAll(Collections.list(it)) }
        runCatching { findResources(name) }.getOrNull()?.let { resources.addAll(Collections.list(it)) }
        parent?.getResources(name)?.let { resources.addAll(Collections.list(it)) }
        return Collections.enumeration(resources)
    }
}
