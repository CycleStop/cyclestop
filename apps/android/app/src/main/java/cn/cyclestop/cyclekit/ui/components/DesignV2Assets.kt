package cn.cyclestop.cyclekit.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.R
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.HomeHeroArt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Bounded in-memory LRU cache (24 MB) for decoded Design v2 asset bitmaps.
 */
object DesignV2BitmapCache {
    private const val MAX_CACHE_KB = 24 * 1024

    private val cache = object : LruCache<String, ImageBitmap>(MAX_CACHE_KB) {
        override fun sizeOf(key: String, value: ImageBitmap): Int {
            val bytes = value.width.toLong() * value.height.toLong() * 4L
            return (bytes / 1024L).toInt().coerceAtLeast(1)
        }
    }

    fun getCached(assetPath: String, maxDimensionPx: Int): ImageBitmap? =
        cache.get(cacheKey(assetPath, maxDimensionPx))

    suspend fun load(
        context: Context,
        assetPath: String,
        maxDimensionPx: Int = 1280,
        isLocalFile: Boolean = false,
    ): ImageBitmap? {
        if (assetPath.isBlank()) return null
        val key = cacheKey("${if (isLocalFile) "file:" else "asset:"}$assetPath", maxDimensionPx)
        cache.get(key)?.let { return it }

        val decoded = withContext(Dispatchers.IO) {
            runCatching {
                if (isLocalFile) {
                    val file = File(assetPath)
                    if (!file.exists() || !file.isFile) return@runCatching null
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    file.inputStream().use { stream ->
                        BitmapFactory.decodeStream(stream, null, bounds)
                    }
                    val sampleSize = computeInSampleSize(
                        srcWidth = bounds.outWidth,
                        srcHeight = bounds.outHeight,
                        maxDimensionPx = maxDimensionPx
                    )
                    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                    file.inputStream().use { stream ->
                        BitmapFactory.decodeStream(stream, null, decodeOpts)
                    }?.asImageBitmap()
                } else {
                    val appAssets = context.applicationContext.assets
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    appAssets.open(assetPath).use { stream ->
                        BitmapFactory.decodeStream(stream, null, bounds)
                    }
                    val sampleSize = computeInSampleSize(
                        srcWidth = bounds.outWidth,
                        srcHeight = bounds.outHeight,
                        maxDimensionPx = maxDimensionPx
                    )
                    val decodeOpts = BitmapFactory.Options().apply {
                        inSampleSize = sampleSize
                    }
                    val bmp = appAssets.open(assetPath).use { stream ->
                        BitmapFactory.decodeStream(stream, null, decodeOpts)
                    }
                    bmp?.asImageBitmap()
                }
            }.getOrNull()
        }

        if (decoded != null) {
            cache.put(key, decoded)
        }
        return decoded
    }

    internal fun computeInSampleSize(srcWidth: Int, srcHeight: Int, maxDimensionPx: Int): Int {
        if (srcWidth <= 0 || srcHeight <= 0 || maxDimensionPx <= 0) return 1
        var sample = 1
        val maxSide = maxOf(srcWidth, srcHeight)
        while ((maxSide / sample) > maxDimensionPx) {
            sample *= 2
        }
        return sample.coerceAtLeast(1)
    }

    private fun cacheKey(assetPath: String, maxDimensionPx: Int): String = "$assetPath@$maxDimensionPx"
}

/**
 * Async LRU-cached asset image renderer for `assets/design-v2/`, `assets/open-packs/`, and
 * sandboxed local pack previews. Renders a clean procedural gradient surface when the asset
 * path is null/blank or excluded in `demo` mode — zero hard dependency on private artwork.
 */
@Composable
fun DesignV2AssetImage(
    assetPath: String?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    maxDimensionPx: Int = 1280,
    alignment: Alignment = Alignment.Center,
    alpha: Float = 1f,
    colorFilter: ColorFilter? = null,
    placeholderColor: Color = Color.Transparent,
    isLocalFile: Boolean = false,
) {
    val context = LocalContext.current
    val cs = CycleStopTheme.colors
    val safePath = assetPath?.trim().orEmpty()
    val cacheLookupPath = if (safePath.isNotEmpty()) "${if (isLocalFile) "file:" else "asset:"}$safePath" else ""
    var bitmap by remember(cacheLookupPath, maxDimensionPx) {
        mutableStateOf(
            if (cacheLookupPath.isNotEmpty()) DesignV2BitmapCache.getCached(cacheLookupPath, maxDimensionPx) else null
        )
    }

    LaunchedEffect(safePath, isLocalFile, maxDimensionPx) {
        if (safePath.isNotEmpty() && bitmap == null) {
            bitmap = DesignV2BitmapCache.load(context, safePath, maxDimensionPx, isLocalFile = isLocalFile)
        }
    }

    val current = bitmap
    if (current != null) {
        Image(
            bitmap = current,
            contentDescription = contentDescription,
            modifier = modifier,
            contentScale = contentScale,
            alignment = alignment,
            alpha = alpha,
            colorFilter = colorFilter
        )
    } else {
        val fallbackBrush = remember(cs.isDark, placeholderColor, cs.anchor, cs.subtle) {
            if (placeholderColor != Color.Transparent) {
                Brush.linearGradient(listOf(placeholderColor, placeholderColor.copy(alpha = 0.85f)))
            } else if (cs.isDark) {
                Brush.linearGradient(listOf(Color(0xFF172030), Color(0xFF0E1420), Color(0xFF1A2538)))
            } else {
                Brush.linearGradient(listOf(Color(0xFF223044), Color(0xFF182232), Color(0xFF2B3D54)))
            }
        }
        Box(modifier = modifier.background(fallbackBrush))
    }
}

/**
 * Authoritative CycleStop A1 brand mark consuming the single-source vector drawable
 * (`res/drawable/ic_cyclestop_mark.xml` for light theme, `ic_cyclestop_mark_dark.xml` for dark theme).
 * Eliminates duplicate hand-drawn Canvas paths.
 */
@Composable
fun CycleStopBrandMark(
    size: Dp = 28.dp,
    modifier: Modifier = Modifier,
    isDark: Boolean = CycleStopTheme.colors.isDark
) {
    val drawableRes = if (isDark) R.drawable.ic_cyclestop_mark_dark else R.drawable.ic_cyclestop_mark
    Image(
        painter = painterResource(id = drawableRes),
        contentDescription = "CycleStop",
        contentScale = ContentScale.Fit,
        modifier = modifier.size(size)
    )
}
