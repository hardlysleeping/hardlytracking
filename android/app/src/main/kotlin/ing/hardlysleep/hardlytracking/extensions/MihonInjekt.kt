package ing.hardlysleep.hardlytracking.extensions

import android.app.Application
import android.content.Context
import eu.kanade.tachiyomi.network.NetworkHelper
import kotlinx.serialization.json.Json
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.InjektModule
import uy.kohesive.injekt.api.InjektRegistrar
import uy.kohesive.injekt.api.InjektScope
import uy.kohesive.injekt.api.InjektionException
import uy.kohesive.injekt.api.TypeReference
import java.lang.reflect.Type

/**
 * The read-only Injekt scope extensions resolve their host objects from (`Injekt.get()`), modelled
 * on Mihon's MetroInjektRegistrar (Apache-2.0, mihonapp/mihon).
 *
 * MangaDex's static initialiser literally does `Injekt.get<Application>()`, and keiyoushi helpers
 * resolve `applicationContext` the same way; without these bindings no source class initialises.
 */
internal class MihonRegistrar(
    private val application: Application,
    private val network: NetworkHelper,
) : InjektRegistrar {

    private val json: Json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    private val bindings: Map<Type, () -> Any> = mapOf(
        Application::class.java to { application },
        Context::class.java to { application },
        NetworkHelper::class.java to { network },
        Json::class.java to { json },
    )

    override fun <R : Any> getInstance(forType: Type): R =
        getInstanceOrNull(forType)
            ?: throw InjektionException("$forType is not exposed to Injekt, add it to MihonRegistrar")

    override fun <R : Any> getInstanceOrElse(forType: Type, default: R): R =
        getInstanceOrNull(forType) ?: default

    override fun <R : Any> getInstanceOrElse(forType: Type, default: () -> R): R =
        getInstanceOrNull(forType) ?: default()

    @Suppress("UNCHECKED_CAST")
    override fun <R : Any> getInstanceOrNull(forType: Type): R? =
        bindings[forType]?.invoke() as R?

    override fun <R : Any, K : Any> getKeyedInstance(forType: Type, key: K): R = unsupported("Keyed injection")

    override fun <R : Any, K : Any> getKeyedInstanceOrElse(forType: Type, key: K, default: R): R =
        unsupported("Keyed injection")

    override fun <R : Any, K : Any> getKeyedInstanceOrElse(forType: Type, key: K, default: () -> R): R =
        unsupported("Keyed injection")

    override fun <R : Any, K : Any> getKeyedInstanceOrNull(forType: Type, key: K): R? =
        unsupported("Keyed injection")

    override fun <R : Any> getLogger(expectedLoggerType: Type, byName: String): R = unsupported("Logger injection")

    override fun <R : Any, T : Any> getLogger(expectedLoggerType: Type, forClass: Class<T>): R =
        unsupported("Logger injection")

    override fun <T : Any> addSingleton(forType: TypeReference<T>, singleInstance: T) = readOnly()

    override fun <R : Any> addSingletonFactory(forType: TypeReference<R>, factoryCalledOnce: () -> R) = readOnly()

    override fun <R : Any> addFactory(forType: TypeReference<R>, factoryCalledEveryTime: () -> R) = readOnly()

    override fun <R : Any> addPerThreadFactory(forType: TypeReference<R>, factoryCalledOncePerThread: () -> R) =
        readOnly()

    override fun <R : Any, K : Any> addPerKeyFactory(forType: TypeReference<R>, factoryCalledPerKey: (K) -> R) =
        readOnly()

    override fun <R : Any, K : Any> addPerThreadPerKeyFactory(
        forType: TypeReference<R>,
        factoryCalledPerKeyPerThread: (K) -> R,
    ) = readOnly()

    override fun <R : Any> addLoggerFactory(
        forLoggerType: TypeReference<R>,
        factoryByName: (String) -> R,
        factoryByClass: (Class<Any>) -> R,
    ) = readOnly()

    override fun <O : Any, T : O> addAlias(
        existingRegisteredType: TypeReference<T>,
        otherAncestorOrInterface: TypeReference<O>,
    ) = readOnly()

    override fun <T : Any> hasFactory(forType: TypeReference<T>): Boolean = forType.type in bindings

    override fun importModule(submodule: InjektModule) = readOnly()

    private fun readOnly(): Nothing = throw UnsupportedOperationException("The host's Injekt instance is read-only")

    private fun unsupported(feature: String): Nothing =
        throw UnsupportedOperationException("$feature is not supported by the host's Injekt instance")
}

internal object MihonInjekt {
    @Volatile
    private var installed = false

    fun ensure(application: Application, network: NetworkHelper) {
        if (installed) return
        synchronized(this) {
            if (installed) return
            Injekt = InjektScope(MihonRegistrar(application, network))
            installed = true
        }
    }
}
