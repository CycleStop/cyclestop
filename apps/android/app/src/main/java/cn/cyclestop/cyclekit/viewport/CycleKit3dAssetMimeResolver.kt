package cn.cyclestop.cyclekit.viewport

import java.util.Locale

/**
 * Explicit MIME type resolver and safe asset path validator for the local 3D WebViewAssetLoader
 * serving `assets/cyclekit-3d/` at `https://appassets.androidplatform.net/assets/cyclekit-3d/`.
 */
object CycleKit3dAssetMimeResolver {

    private val extensionMimeMap: Map<String, String> = mapOf(
        "glb" to "model/gltf-binary",
        "hdr" to "application/octet-stream",
        "webp" to "image/webp",
        "wasm" to "application/wasm",
        "ktx2" to "image/ktx2",
        "js" to "text/javascript",
        "mjs" to "text/javascript",
        "html" to "text/html",
        "htm" to "text/html",
        "css" to "text/css",
        "json" to "application/json",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "png" to "image/png",
        "svg" to "image/svg+xml"
    )

    fun resolveMimeType(path: String): String {
        val cleanPath = path.substringBefore('?').substringBefore('#')
        val fileName = cleanPath.substringAfterLast('/')
        val ext = fileName.substringAfterLast('.', "").lowercase(Locale.US)
        return extensionMimeMap[ext] ?: "application/octet-stream"
    }

    /**
     * Validates a relative asset path under `cyclekit-3d/` and rejects traversal (`..`),
     * leading slashes, or backslashes. Returns the normalized asset path `cyclekit-3d/<rel>` or null.
     */
    fun toSafeAssetPath(relativePath: String): String? {
        val stripped = relativePath.substringBefore('?').substringBefore('#').trimStart('/')
        val effective = if (stripped.isEmpty()) "index.html" else stripped
        if (effective.contains('\\') || effective.contains('\u0000')) return null
        val segments = effective.split('/')
        if (segments.any { it == ".." || it == "." || it.isEmpty() }) return null
        return "cyclekit-3d/$effective"
    }
}
