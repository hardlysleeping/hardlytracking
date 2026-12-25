package eu.kanade.tachiyomi.source.model

class Page(
    val index: Int,
    val url: String = "",
    var imageUrl: String? = null,
    var uri: android.net.Uri? = null,
)
