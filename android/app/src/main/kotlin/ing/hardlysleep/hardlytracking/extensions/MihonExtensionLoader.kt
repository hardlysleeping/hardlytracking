package ing.hardlysleep.hardlytracking.extensions

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.core.content.pm.PackageInfoCompat
import eu.kanade.tachiyomi.source.CatalogueSource
import eu.kanade.tachiyomi.source.Source
import eu.kanade.tachiyomi.source.SourceFactory
import eu.kanade.tachiyomi.source.online.HttpSource
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

/** One extension that loaded successfully, with the source instances it exposes. */
class LoadedExtension(
    val packageName: String,
    val name: String,
    val versionName: String,
    val versionCode: Long,
    val libVersion: Double,
    /** SHA-256 of the APK bytes: the `extensionId` the `/dalvik` protocol keys on. */
    val extensionId: String,
    val isShared: Boolean,
    /** The private `.ext` file; null for a system-installed extension. */
    val file: File?,
    val sources: List<Source>,
    val lang: String,
)

/**
 * A port of Mihon's native Android extension loader (Apache-2.0, mihonapp/mihon
 * `eu/kanade/tachiyomi/extension/util/ExtensionLoader.kt`).
 *
 * Two kinds of extension exist, exactly as in Mihon:
 *  - **shared**: an APK installed by the system (Mihon, Tachiyomi, Komikku...); its package
 *    declares feature `tachiyomi.extension`;
 *  - **private**: an APK we copied into app storage under `filesDir/exts/<package>.ext`.
 *
 * The metadata keys, the lib-version gate (`tachiyomix.extensionLib` = 1.6), the signing-key and
 * no-downgrade checks, and the delegate-last class loader are Mihon's. The trust-store check is
 * deliberately absent: this host has no repository trust database, so any signed extension the
 * user installs or copies is accepted (recorded by its signature hash, never discarded).
 *
 * Legacy files written by the previous build's ExtensionSourceLoader live in
 * `filesDir/extensions/<sha256>.apk`; they are read too so an existing install keeps working, and
 * an install of the same package replaces them.
 */
object MihonExtensionLoader {
    private const val TAG = "MihonExtensionLoader"

    const val EXTENSION_FEATURE = "tachiyomi.extension"
    private const val METADATA_SOURCE_CLASS = "tachiyomi.extension.class"
    private const val METADATA_NAME = "tachiyomix.name"
    private const val METADATA_EXTENSION_LIB = "tachiyomix.extensionLib"
    private const val METADATA_CONTENT_WARNING = "tachiyomix.contentWarning"

    val SUPPORTED_LIB_VERSIONS = listOf(1.6)

    private const val PRIVATE_EXTENSION_EXTENSION = "ext"
    private const val LEGACY_EXTENSION_EXTENSION = "apk"

    @Suppress("DEPRECATION")
    private val PACKAGE_FLAGS: Int
        get() =
            PackageManager.GET_CONFIGURATIONS or
                PackageManager.GET_META_DATA or
                PackageManager.GET_SIGNATURES or
                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else 0)

    fun privateDir(context: Context): File =
        File(context.filesDir, "exts").also { if (!it.exists()) it.mkdirs() }

    fun legacyDir(context: Context): File = File(context.filesDir, "extensions")

    fun contentWarningOf(info: PackageInfo): Int =
        info.applicationInfo?.metaData?.getInt(METADATA_CONTENT_WARNING, 0) ?: 0

    fun isPackageAnExtension(info: PackageInfo): Boolean =
        info.reqFeatures?.any { it.name == EXTENSION_FEATURE } == true

    fun sha256(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return hex(digest.digest())
    }

    private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

    fun archivePackageInfo(context: Context, file: File): PackageInfo? {
        val pm = context.packageManager
        val info = if (Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(file.absolutePath, PackageManager.PackageInfoFlags.of(PACKAGE_FLAGS.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(file.absolutePath, PACKAGE_FLAGS)
        }
        info?.applicationInfo?.let { fixBasePaths(it, file.absolutePath) }
        return info
    }

    /** The SHA-256 digests of the package's signing certificates (current history for P+). */
    fun signaturesOf(info: PackageInfo): List<String> {
        val signatures: Array<Signature>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo
            when {
                signingInfo == null -> null
                signingInfo.hasMultipleSigners() -> signingInfo.apkContentsSigners
                else -> signingInfo.signingCertificateHistory
            }
        } else {
            @Suppress("DEPRECATION")
            info.signatures
        }
        return signatures?.map { sha256(it.toByteArray()) } ?: emptyList()
    }

    fun versionCodeOf(info: PackageInfo): Long = PackageInfoCompat.getLongVersionCode(info)

    private fun libVersionOf(meta: Bundle): Double? =
        meta.get(METADATA_EXTENSION_LIB)?.toString()?.toDoubleOrNull()

    /** On Android 13+ getPackageArchiveInfo's ApplicationInfo has no sourceDir; assets/classloader need it. */
    private fun fixBasePaths(appInfo: ApplicationInfo, apkPath: String) {
        if (appInfo.sourceDir == null) appInfo.sourceDir = apkPath
        if (appInfo.publicSourceDir == null) appInfo.publicSourceDir = apkPath
    }

    private data class ExtensionInfo(
        val packageInfo: PackageInfo,
        val isShared: Boolean,
        val file: File?,
    )

    /** Every extension this device can run, loaded from scratch. Broken extensions are skipped. */
    fun loadAll(context: Context): List<LoadedExtension> {
        val out = ArrayList<LoadedExtension>()
        val found = ArrayList<ExtensionInfo>()

        // Shared: extension packages installed for any Mihon-family app on this device.
        val pm = context.packageManager
        val installed = if (Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            pm.getInstalledPackages(PackageManager.PackageInfoFlags.of(PACKAGE_FLAGS.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getInstalledPackages(PACKAGE_FLAGS)
        }
        for (pkg in installed) {
            if (isPackageAnExtension(pkg)) found.add(ExtensionInfo(pkg, true, null))
        }

        // Private: our own .ext files (new) and the legacy .apk copies.
        for ((dir, suffix) in listOf(privateDir(context) to PRIVATE_EXTENSION_EXTENSION, legacyDir(context) to LEGACY_EXTENSION_EXTENSION)) {
            val files = dir.listFiles { f -> f.isFile && f.extension.equals(suffix, ignoreCase = true) } ?: continue
            for (file in files.sortedBy { it.name }) {
                val pkg = archivePackageInfo(context, file) ?: continue
                if (!isPackageAnExtension(pkg)) continue
                found.add(ExtensionInfo(pkg, false, file))
            }
        }

        for ((pkgName, list) in found.groupBy { it.packageInfo.packageName }) {
            val shared = list.filter { it.isShared }.maxByOrNull { versionCodeOf(it.packageInfo) }
            val priv = list.filterNot { it.isShared }.maxByOrNull { versionCodeOf(it.packageInfo) }
            val chosen = selectPackage(shared, priv) ?: continue
            try {
                out.add(load(context, chosen))
            } catch (error: Throwable) {
                Log.w(TAG, "skip extension $pkgName: ${rootMessage(error)}")
            }
        }
        return out.sortedBy { it.name.lowercase() }
    }

    /**
     * Install an APK's bytes as a private extension and load it.
     *
     * Refuses, like Mihon: a file that is not an extension package, an unsigned APK, a downgrade of
     * an installed version, and an update whose signing history does not contain the installed key.
     */
    fun install(context: Context, bytes: ByteArray): LoadedExtension {
        val id = sha256(bytes)
        val stagingDir = File(context.cacheDir, "extension-installs").also { it.mkdirs() }
        val temp = File(stagingDir, "install-$id.apk")
        try {
            FileOutputStream(temp).use { it.write(bytes) }
            val incoming = archivePackageInfo(context, temp)
                ?: throw IllegalArgumentException("the file isn't an Android package")
            if (!isPackageAnExtension(incoming)) {
                throw IllegalArgumentException("${incoming.packageName} isn't an extension")
            }
            val incomingSignatures = signaturesOf(incoming)
            if (incomingSignatures.isEmpty()) throw IllegalArgumentException("The extension isn't signed")

            val pkgName = incoming.packageName
            val current = currentPrivateExtension(context, pkgName)
            if (current != null) {
                if (versionCodeOf(incoming) < versionCodeOf(current)) {
                    throw IllegalArgumentException("The installed version is newer, and downgrading isn't allowed")
                }
                val currentSignatures = signaturesOf(current)
                if (currentSignatures.isNotEmpty() && !incomingSignatures.containsAll(currentSignatures)) {
                    throw IllegalArgumentException("It isn't signed with the same key as the installed extension")
                }
            }

            val dir = privateDir(context)
            val target = File(dir, "$pkgName.$PRIVATE_EXTENSION_EXTENSION")
            val staged = File(dir, "$pkgName.$PRIVATE_EXTENSION_EXTENSION.part")
            temp.copyTo(staged, overwrite = true)
            if (target.exists()) target.delete()
            if (!staged.renameTo(target)) throw IOException("Unable to replace ${target.name}")
            target.setReadOnly()

            // Drop legacy copies of the same package so the old loader path cannot resurface it.
            for (old in legacyDir(context).listFiles() ?: emptyArray()) {
                if (!old.isFile) continue
                val oldPkg = runCatching { archivePackageInfo(context, old)?.packageName }.getOrNull()
                if (oldPkg == pkgName) old.delete()
            }

            val installed = archivePackageInfo(context, target)
                ?: throw IllegalStateException("could not read back ${target.name}")
            return load(context, ExtensionInfo(installed, false, target))
        } finally {
            temp.delete()
        }
    }

    /** The newest private copy of a package (new .ext or legacy .apk), for the update checks. */
    private fun currentPrivateExtension(context: Context, pkgName: String): PackageInfo? {
        val candidates = ArrayList<PackageInfo>()
        val ext = File(privateDir(context), "$pkgName.$PRIVATE_EXTENSION_EXTENSION")
        if (ext.isFile) archivePackageInfo(context, ext)?.let { candidates.add(it) }
        for (file in legacyDir(context).listFiles() ?: emptyArray()) {
            if (!file.isFile || !file.extension.equals(LEGACY_EXTENSION_EXTENSION, ignoreCase = true)) continue
            val info = archivePackageInfo(context, file) ?: continue
            if (info.packageName == pkgName) candidates.add(info)
        }
        return candidates.maxByOrNull { versionCodeOf(it) }
    }

    private fun load(context: Context, info: ExtensionInfo): LoadedExtension {
        val pkg = info.packageInfo
        val appInfo = pkg.applicationInfo ?: throw IllegalStateException("missing application info")
        val meta = appInfo.metaData ?: throw IllegalStateException("missing metadata")
        val pkgName = pkg.packageName
        val extName = meta.getString(METADATA_NAME) ?: pkgName
        val versionName = pkg.versionName ?: ""
        val versionCode = versionCodeOf(pkg)
        val libVersion = libVersionOf(meta)
        if (libVersion == null || libVersion !in SUPPORTED_LIB_VERSIONS) {
            throw IllegalStateException(
                "$extName uses extension-lib $libVersion; this host supports ${SUPPORTED_LIB_VERSIONS.joinToString()}",
            )
        }
        if (signaturesOf(pkg).isEmpty()) throw IllegalStateException("$extName isn't signed")
        if (versionName.isEmpty()) throw IllegalStateException("$extName has no versionName")

        val apkPath = appInfo.sourceDir ?: info.file?.absolutePath
            ?: throw IllegalStateException("$extName has no APK path")
        val apkFile = info.file ?: File(apkPath)
        if (!apkFile.isFile) throw IllegalStateException("$extName's APK is missing at $apkPath")

        val classLoader = delegateLastClassLoader(apkPath, null, context.classLoader)

        val sourceClasses = meta.getString(METADATA_SOURCE_CLASS)?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("$extName declares no $METADATA_SOURCE_CLASS")
        val sources = sourceClasses.split(';')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .flatMap { raw ->
                val className = if (raw.startsWith(".")) pkgName + raw else raw
                val instance = Class.forName(className, false, classLoader).getDeclaredConstructor().newInstance()
                when (instance) {
                    is Source -> listOf(instance)
                    is SourceFactory -> instance.createSources()
                    else -> throw IllegalStateException("Unknown source class type: ${instance.javaClass.name}")
                }
            }
        if (sources.isEmpty()) throw IllegalStateException("$extName exposed no sources")

        val langs = sources.mapNotNull { source ->
            when (source) {
                is CatalogueSource -> source.lang.takeIf { it.isNotBlank() }
                else -> null
            }
        }.toSet()
        val lang = when (langs.size) {
            0 -> ""
            1 -> langs.first()
            else -> "all"
        }
        val hasHttpSource = sources.any { it is HttpSource }
        return LoadedExtension(
            packageName = pkgName,
            name = extName,
            versionName = versionName,
            versionCode = versionCode,
            libVersion = libVersion,
            extensionId = sha256(apkFile),
            isShared = info.isShared,
            file = if (info.isShared) null else apkFile,
            sources = sources,
            lang = if (hasHttpSource || lang.isNotEmpty()) lang else "",
        )
    }

    /** Shared wins on equal version code; a newer private copy wins over an older shared install. */
    private fun selectPackage(shared: ExtensionInfo?, private: ExtensionInfo?): ExtensionInfo? = when {
        private == null -> shared
        shared == null -> private
        versionCodeOf(shared.packageInfo) >= versionCodeOf(private.packageInfo) -> shared
        else -> private
    }
}

/** The message of the deepest cause, which is the one that says what went wrong. */
internal fun rootMessage(error: Throwable): String {
    var root = error
    while (root.cause != null && root.cause !== root) root = root.cause!!
    return listOfNotNull(root.javaClass.simpleName, root.message).joinToString(": ").ifBlank { "unknown error" }
}
