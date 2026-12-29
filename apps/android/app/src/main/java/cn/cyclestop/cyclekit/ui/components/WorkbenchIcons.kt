package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Clean Compose `ImageVector` icon set ported 1:1 from Desktop
 * `apps/desktop/src/renderer/src/components/workbench/WorkbenchIcons.tsx` (Lucide 24×24, 2px stroke).
 * Zero third-party icon dependency required.
 */
object WorkbenchIcons {

    private fun strokeIcon(
        name: String,
        strokeWidth: Float = 2f,
        block: ImageVector.Builder.() -> Unit
    ): ImageVector = ImageVector.Builder(
        name = name,
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f
    ).apply(block).build()

    private fun ImageVector.Builder.strokePath(
        strokeWidth: Float = 2f,
        fill: SolidColor? = null,
        pathBuilder: PathBuilder.() -> Unit
    ) {
        path(
            fill = fill,
            stroke = SolidColor(Color.Black),
            strokeLineWidth = strokeWidth,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            pathBuilder = pathBuilder
        )
    }

    private fun PathBuilder.circle(cx: Float, cy: Float, r: Float) {
        moveTo(cx + r, cy)
        arcTo(r, r, 0f, isMoreThanHalf = true, isPositiveArc = false, cx - r, cy)
        arcTo(r, r, 0f, isMoreThanHalf = true, isPositiveArc = false, cx + r, cy)
        close()
    }

    val Play: ImageVector by lazy {
        strokeIcon("Play") {
            strokePath(fill = SolidColor(Color.Black)) {
                moveTo(6f, 4f)
                lineTo(20f, 12f)
                lineTo(6f, 20f)
                close()
            }
        }
    }

    val Pause: ImageVector by lazy {
        strokeIcon("Pause") {
            strokePath(fill = SolidColor(Color.Black)) {
                moveTo(6f, 4f)
                horizontalLineTo(10f)
                verticalLineTo(20f)
                horizontalLineTo(6f)
                close()
                moveTo(14f, 4f)
                horizontalLineTo(18f)
                verticalLineTo(20f)
                horizontalLineTo(14f)
                close()
            }
        }
    }

    val SkipForward: ImageVector by lazy {
        strokeIcon("SkipForward") {
            strokePath {
                moveTo(5f, 4f)
                lineTo(15f, 12f)
                lineTo(5f, 20f)
                close()
                moveTo(19f, 5f)
                verticalLineTo(19f)
            }
        }
    }

    val ArrowRight: ImageVector by lazy {
        strokeIcon("ArrowRight") {
            strokePath {
                moveTo(5f, 12f)
                horizontalLineTo(19f)
                moveTo(12f, 5f)
                lineTo(19f, 12f)
                lineTo(12f, 19f)
            }
        }
    }

    val ArrowUpRight: ImageVector by lazy {
        strokeIcon("ArrowUpRight") {
            strokePath {
                moveTo(7f, 17f)
                lineTo(17f, 7f)
                moveTo(7f, 7f)
                horizontalLineTo(17f)
                verticalLineTo(17f)
            }
        }
    }

    val Bike: ImageVector by lazy {
        strokeIcon("Bike") {
            strokePath {
                circle(18.5f, 17.5f, 3.5f)
                circle(5.5f, 17.5f, 3.5f)
                circle(15f, 5f, 1f)
                moveTo(12f, 17.5f)
                verticalLineTo(14f)
                lineToRelative(-3f, -3f)
                lineToRelative(4f, -3f)
                lineToRelative(2f, 3f)
                horizontalLineToRelative(2f)
            }
        }
    }

    val HeartPulse: ImageVector by lazy {
        strokeIcon("HeartPulse") {
            strokePath {
                moveTo(19f, 14f)
                curveTo(20.49f, 12.54f, 22f, 10.79f, 22f, 8.5f)
                arcTo(5.5f, 5.5f, 0f, isMoreThanHalf = false, isPositiveArc = false, 16.5f, 3f)
                curveTo(14.74f, 3f, 13.5f, 3.5f, 12f, 5f)
                curveTo(10.5f, 3.5f, 9.26f, 3f, 7.5f, 3f)
                arcTo(5.5f, 5.5f, 0f, isMoreThanHalf = false, isPositiveArc = false, 2f, 8.5f)
                curveTo(2f, 10.8f, 3.5f, 12.55f, 5f, 14f)
                lineTo(12f, 21f)
                close()
                moveTo(3.22f, 12f)
                horizontalLineTo(9.5f)
                lineTo(10f, 11f)
                lineTo(12f, 15.5f)
                lineTo(14f, 8.5f)
                lineTo(15.5f, 12f)
                horizontalLineTo(20.77f)
            }
        }
    }

    val Gauge: ImageVector by lazy {
        strokeIcon("Gauge") {
            strokePath {
                moveTo(12f, 14f)
                lineTo(16f, 10f)
                moveTo(3.34f, 19f)
                arcTo(10f, 10f, 0f, isMoreThanHalf = true, isPositiveArc = true, 20.66f, 19f)
            }
        }
    }

    val Sun: ImageVector by lazy {
        strokeIcon("Sun") {
            strokePath {
                circle(12f, 12f, 4f)
                moveTo(12f, 2f); verticalLineTo(4f)
                moveTo(12f, 20f); verticalLineTo(22f)
                moveTo(4.93f, 4.93f); lineTo(6.34f, 6.34f)
                moveTo(17.66f, 17.66f); lineTo(19.07f, 19.07f)
                moveTo(2f, 12f); horizontalLineTo(4f)
                moveTo(20f, 12f); horizontalLineTo(22f)
                moveTo(6.34f, 17.66f); lineTo(4.93f, 19.07f)
                moveTo(19.07f, 4.93f); lineTo(17.66f, 6.34f)
            }
        }
    }

    val Moon: ImageVector by lazy {
        strokeIcon("Moon") {
            strokePath {
                moveTo(12f, 3f)
                arcTo(6f, 6f, 0f, isMoreThanHalf = false, isPositiveArc = false, 21f, 12f)
                arcTo(9f, 9f, 0f, isMoreThanHalf = true, isPositiveArc = true, 12f, 3f)
                close()
            }
        }
    }

    val Refresh: ImageVector by lazy {
        strokeIcon("Refresh") {
            strokePath {
                moveTo(3f, 12f)
                arcTo(9f, 9f, 0f, isMoreThanHalf = false, isPositiveArc = true, 12f, 3f)
                arcTo(9.75f, 9.75f, 0f, isMoreThanHalf = false, isPositiveArc = true, 18.74f, 5.74f)
                lineTo(21f, 8f)
                moveTo(21f, 3f)
                verticalLineTo(8f)
                horizontalLineTo(16f)
                moveTo(21f, 12f)
                arcTo(9f, 9f, 0f, isMoreThanHalf = false, isPositiveArc = true, 12f, 21f)
                arcTo(9.75f, 9.75f, 0f, isMoreThanHalf = false, isPositiveArc = true, 5.26f, 18.26f)
                lineTo(3f, 16f)
                moveTo(8f, 16f)
                horizontalLineTo(3f)
                verticalLineTo(21f)
            }
        }
    }

    val Settings: ImageVector by lazy {
        strokeIcon("Settings") {
            strokePath {
                circle(12f, 12f, 3f)
                moveTo(19.4f, 15f)
                arcTo(1.65f, 1.65f, 0f, false, false, 19.73f, 16.82f)
                lineTo(19.79f, 16.88f)
                arcTo(2f, 2f, 0f, false, true, 16.96f, 19.71f)
                lineTo(16.9f, 19.65f)
                arcTo(1.65f, 1.65f, 0f, false, false, 15.08f, 19.32f)
                arcTo(1.65f, 1.65f, 0f, false, false, 14.08f, 20.83f)
                verticalLineTo(21f)
                arcTo(2f, 2f, 0f, false, true, 10.08f, 21f)
                verticalLineTo(20.91f)
                arcTo(1.65f, 1.65f, 0f, false, false, 9f, 19.4f)
                arcTo(1.65f, 1.65f, 0f, false, false, 7.18f, 19.73f)
                lineTo(7.12f, 19.79f)
                arcTo(2f, 2f, 0f, false, true, 4.29f, 16.96f)
                lineTo(4.35f, 16.9f)
                arcTo(1.65f, 1.65f, 0f, false, false, 4.68f, 15.08f)
                arcTo(1.65f, 1.65f, 0f, false, false, 3.17f, 14.08f)
                horizontalLineTo(3f)
                arcTo(2f, 2f, 0f, false, true, 3f, 10.08f)
                horizontalLineTo(3.09f)
                arcTo(1.65f, 1.65f, 0f, false, false, 4.6f, 9f)
                arcTo(1.65f, 1.65f, 0f, false, false, 4.27f, 7.18f)
                lineTo(4.21f, 7.12f)
                arcTo(2f, 2f, 0f, false, true, 7.04f, 4.29f)
                lineTo(7.1f, 4.35f)
                arcTo(1.65f, 1.65f, 0f, false, false, 8.92f, 4.68f)
                horizontalLineTo(9f)
                arcTo(1.65f, 1.65f, 0f, false, false, 10f, 3.17f)
                verticalLineTo(3f)
                arcTo(2f, 2f, 0f, false, true, 14f, 3f)
                verticalLineTo(3.09f)
                arcTo(1.65f, 1.65f, 0f, false, false, 15f, 4.6f)
                arcTo(1.65f, 1.65f, 0f, false, false, 16.82f, 4.27f)
                lineTo(16.88f, 4.21f)
                arcTo(2f, 2f, 0f, false, true, 19.71f, 7.04f)
                lineTo(19.65f, 7.1f)
                arcTo(1.65f, 1.65f, 0f, false, false, 19.32f, 8.92f)
                verticalLineTo(9f)
                arcTo(1.65f, 1.65f, 0f, false, false, 20.83f, 10f)
                horizontalLineTo(21f)
                arcTo(2f, 2f, 0f, false, true, 21f, 14f)
                horizontalLineTo(20.91f)
                arcTo(1.65f, 1.65f, 0f, false, false, 19.4f, 15f)
                close()
            }
        }
    }

    val X: ImageVector by lazy {
        strokeIcon("X") {
            strokePath {
                moveTo(18f, 6f); lineTo(6f, 18f)
                moveTo(6f, 6f); lineTo(18f, 18f)
            }
        }
    }

    val Search: ImageVector by lazy {
        strokeIcon("Search") {
            strokePath {
                circle(11f, 11f, 8f)
                moveTo(21f, 21f); lineTo(16.7f, 16.7f)
            }
        }
    }

    val Award: ImageVector by lazy {
        strokeIcon("Award") {
            strokePath {
                circle(12f, 8f, 6f)
                moveTo(15.48f, 12.89f)
                lineTo(17f, 22f)
                lineTo(12f, 19f)
                lineTo(7f, 22f)
                lineTo(8.52f, 12.89f)
            }
        }
    }

    val Star: ImageVector by lazy {
        strokeIcon("Star") {
            strokePath {
                moveTo(12f, 2f)
                lineTo(15.09f, 8.26f)
                lineTo(22f, 9.27f)
                lineTo(17f, 14.14f)
                lineTo(18.18f, 21.02f)
                lineTo(12f, 17.77f)
                lineTo(5.82f, 21.02f)
                lineTo(7f, 14.14f)
                lineTo(2f, 9.27f)
                lineTo(8.91f, 8.26f)
                close()
            }
        }
    }

    val StarFilled: ImageVector by lazy {
        strokeIcon("StarFilled") {
            strokePath(fill = SolidColor(Color.Black)) {
                moveTo(12f, 2f)
                lineTo(15.09f, 8.26f)
                lineTo(22f, 9.27f)
                lineTo(17f, 14.14f)
                lineTo(18.18f, 21.02f)
                lineTo(12f, 17.77f)
                lineTo(5.82f, 21.02f)
                lineTo(7f, 14.14f)
                lineTo(2f, 9.27f)
                lineTo(8.91f, 8.26f)
                close()
            }
        }
    }

    val Image: ImageVector by lazy {
        strokeIcon("Image") {
            strokePath {
                moveTo(5f, 3f)
                horizontalLineTo(19f)
                arcTo(2f, 2f, 0f, false, true, 21f, 5f)
                verticalLineTo(19f)
                arcTo(2f, 2f, 0f, false, true, 19f, 21f)
                horizontalLineTo(5f)
                arcTo(2f, 2f, 0f, false, true, 3f, 19f)
                verticalLineTo(5f)
                arcTo(2f, 2f, 0f, false, true, 5f, 3f)
                close()
                circle(9f, 9f, 2f)
                moveTo(21f, 15f)
                lineTo(17.91f, 11.91f)
                arcTo(2f, 2f, 0f, false, false, 15.09f, 11.91f)
                lineTo(6f, 21f)
            }
        }
    }

    val Route: ImageVector by lazy {
        strokeIcon("Route") {
            strokePath {
                circle(6f, 19f, 3f)
                moveTo(9f, 19f)
                horizontalLineTo(17.5f)
                arcTo(3.5f, 3.5f, 0f, false, false, 17.5f, 12f)
                horizontalLineTo(6.5f)
                arcTo(3.5f, 3.5f, 0f, false, true, 6.5f, 5f)
                horizontalLineTo(15f)
                circle(18f, 5f, 3f)
            }
        }
    }

    val ChevronLeft: ImageVector by lazy {
        strokeIcon("ChevronLeft") {
            strokePath {
                moveTo(15f, 18f)
                lineTo(9f, 12f)
                lineTo(15f, 6f)
            }
        }
    }

    val ChevronRight: ImageVector by lazy {
        strokeIcon("ChevronRight") {
            strokePath {
                moveTo(9f, 18f)
                lineTo(15f, 12f)
                lineTo(9f, 6f)
            }
        }
    }

    val ChevronDown: ImageVector by lazy {
        strokeIcon("ChevronDown") {
            strokePath {
                moveTo(6f, 9f)
                lineTo(12f, 15f)
                lineTo(18f, 9f)
            }
        }
    }

    val Check: ImageVector by lazy {
        strokeIcon("Check") {
            strokePath {
                moveTo(20f, 6f)
                lineTo(9f, 17f)
                lineTo(4f, 12f)
            }
        }
    }

    val CheckCircle: ImageVector by lazy {
        strokeIcon("CheckCircle") {
            strokePath {
                circle(12f, 12f, 10f)
                moveTo(9f, 12f)
                lineTo(11f, 14f)
                lineTo(15f, 10f)
            }
        }
    }

    val AlertTriangle: ImageVector by lazy {
        strokeIcon("AlertTriangle") {
            strokePath {
                moveTo(21.73f, 18f)
                lineTo(13.73f, 4f)
                arcTo(2f, 2f, 0f, false, false, 10.25f, 4f)
                lineTo(2.25f, 18f)
                arcTo(2f, 2f, 0f, false, false, 4f, 21f)
                horizontalLineTo(20f)
                arcTo(2f, 2f, 0f, false, false, 21.73f, 18f)
                close()
                moveTo(12f, 9f); verticalLineTo(13f)
                moveTo(12f, 17f); horizontalLineTo(12.01f)
            }
        }
    }

    val Radio: ImageVector by lazy {
        strokeIcon("Radio") {
            strokePath {
                moveTo(4.9f, 19.1f)
                curveTo(1f, 15.2f, 1f, 8.8f, 4.9f, 4.9f)
                moveTo(7.8f, 16.2f)
                curveTo(5.5f, 13.9f, 5.5f, 10.1f, 7.8f, 7.7f)
                circle(12f, 12f, 2f)
                moveTo(16.2f, 7.8f)
                curveTo(18.5f, 10.1f, 18.5f, 13.9f, 16.2f, 16.3f)
                moveTo(19.1f, 4.9f)
                curveTo(23f, 8.8f, 23f, 15.1f, 19.1f, 19f)
            }
        }
    }

    val CloudUpload: ImageVector by lazy {
        strokeIcon("CloudUpload") {
            strokePath {
                moveTo(12f, 13f); verticalLineTo(21f)
                moveTo(4f, 14.9f)
                arcTo(7f, 7f, 0f, true, true, 15.71f, 8f)
                horizontalLineTo(17.5f)
                arcTo(4.5f, 4.5f, 0f, false, true, 20f, 16.24f)
                moveTo(8f, 17f); lineTo(12f, 13f); lineTo(16f, 17f)
            }
        }
    }

    val HardDrive: ImageVector by lazy {
        strokeIcon("HardDrive") {
            strokePath {
                moveTo(22f, 12f); horizontalLineTo(2f)
                moveTo(5.45f, 5.11f)
                lineTo(2f, 12f)
                verticalLineTo(18f)
                arcTo(2f, 2f, 0f, false, false, 4f, 20f)
                horizontalLineTo(20f)
                arcTo(2f, 2f, 0f, false, false, 22f, 18f)
                verticalLineTo(12f)
                lineTo(18.55f, 5.11f)
                arcTo(2f, 2f, 0f, false, false, 16.76f, 4f)
                horizontalLineTo(7.24f)
                arcTo(2f, 2f, 0f, false, false, 5.45f, 5.11f)
                close()
                moveTo(6f, 16f); horizontalLineTo(6.01f)
                moveTo(10f, 16f); horizontalLineTo(10.01f)
            }
        }
    }

    val WifiOff: ImageVector by lazy {
        strokeIcon("WifiOff") {
            strokePath {
                moveTo(12f, 20f); horizontalLineTo(12.01f)
                moveTo(8.5f, 16.43f)
                arcTo(5f, 5f, 0f, false, true, 15.5f, 16.43f)
                moveTo(5f, 12.86f)
                arcTo(10f, 10f, 0f, false, true, 10.17f, 10.17f)
                moveTo(19f, 12.86f)
                arcTo(10f, 10f, 0f, false, false, 16.99f, 11.34f)
                moveTo(2f, 8.82f)
                arcTo(15f, 15f, 0f, false, true, 6.18f, 6.18f)
                moveTo(22f, 8.82f)
                arcTo(15f, 15f, 0f, false, false, 10.71f, 5.06f)
                moveTo(2f, 2f); lineTo(22f, 22f)
            }
        }
    }

    val LogIn: ImageVector by lazy {
        strokeIcon("LogIn") {
            strokePath {
                moveTo(15f, 3f)
                horizontalLineTo(19f)
                arcTo(2f, 2f, 0f, false, true, 21f, 5f)
                verticalLineTo(19f)
                arcTo(2f, 2f, 0f, false, true, 19f, 21f)
                horizontalLineTo(15f)
                moveTo(10f, 17f); lineTo(15f, 12f); lineTo(10f, 7f)
                moveTo(15f, 12f); horizontalLineTo(3f)
            }
        }
    }

    val LogOut: ImageVector by lazy {
        strokeIcon("LogOut") {
            strokePath {
                moveTo(9f, 21f)
                horizontalLineTo(5f)
                arcTo(2f, 2f, 0f, false, true, 3f, 19f)
                verticalLineTo(5f)
                arcTo(2f, 2f, 0f, false, true, 5f, 3f)
                horizontalLineTo(9f)
                moveTo(16f, 17f); lineTo(21f, 12f); lineTo(16f, 7f)
                moveTo(21f, 12f); horizontalLineTo(9f)
            }
        }
    }

    val Sliders: ImageVector by lazy {
        strokeIcon("Sliders") {
            strokePath {
                moveTo(4f, 21f); verticalLineTo(14f)
                moveTo(4f, 10f); verticalLineTo(3f)
                moveTo(12f, 21f); verticalLineTo(12f)
                moveTo(12f, 8f); verticalLineTo(3f)
                moveTo(20f, 21f); verticalLineTo(16f)
                moveTo(20f, 12f); verticalLineTo(3f)
                moveTo(1f, 14f); horizontalLineTo(7f)
                moveTo(9f, 8f); horizontalLineTo(15f)
                moveTo(17f, 16f); horizontalLineTo(23f)
            }
        }
    }

    val Camera: ImageVector by lazy {
        strokeIcon("Camera") {
            strokePath {
                moveTo(14.5f, 4f)
                horizontalLineTo(9.5f)
                lineTo(7.5f, 7f)
                horizontalLineTo(4f)
                arcTo(2f, 2f, 0f, false, false, 2f, 9f)
                verticalLineTo(18f)
                arcTo(2f, 2f, 0f, false, false, 4f, 20f)
                horizontalLineTo(20f)
                arcTo(2f, 2f, 0f, false, false, 22f, 18f)
                verticalLineTo(9f)
                arcTo(2f, 2f, 0f, false, false, 20f, 7f)
                horizontalLineTo(16.5f)
                close()
                circle(12f, 13f, 3.5f)
            }
        }
    }

    val Shield: ImageVector by lazy {
        strokeIcon("Shield") {
            strokePath {
                moveTo(12f, 22f)
                curveTo(12f, 22f, 20f, 18f, 20f, 12f)
                verticalLineTo(5f)
                lineTo(12f, 2f)
                lineTo(4f, 5f)
                verticalLineTo(12f)
                curveTo(4f, 18f, 12f, 22f, 12f, 22f)
                close()
            }
        }
    }

    val Sparkles: ImageVector by lazy {
        strokeIcon("Sparkles") {
            strokePath {
                moveTo(12f, 3f)
                lineTo(10.09f, 8.81f)
                arcTo(2f, 2f, 0f, false, true, 8.81f, 10.09f)
                lineTo(3f, 12f)
                lineTo(8.81f, 13.91f)
                arcTo(2f, 2f, 0f, false, true, 10.09f, 15.19f)
                lineTo(12f, 21f)
                lineTo(13.91f, 15.19f)
                arcTo(2f, 2f, 0f, false, true, 15.19f, 13.91f)
                lineTo(21f, 12f)
                lineTo(15.19f, 10.09f)
                arcTo(2f, 2f, 0f, false, true, 13.91f, 8.81f)
                close()
            }
        }
    }

    val Download: ImageVector by lazy {
        strokeIcon("Download") {
            strokePath {
                moveTo(21f, 15f)
                verticalLineTo(19f)
                arcTo(2f, 2f, 0f, false, true, 19f, 21f)
                horizontalLineTo(5f)
                arcTo(2f, 2f, 0f, false, true, 3f, 19f)
                verticalLineTo(15f)
                moveTo(7f, 10f); lineTo(12f, 15f); lineTo(17f, 10f)
                moveTo(12f, 15f); verticalLineTo(3f)
            }
        }
    }

    val Copy: ImageVector by lazy {
        strokeIcon("Copy") {
            strokePath {
                moveTo(10f, 8f)
                horizontalLineTo(20f)
                arcTo(2f, 2f, 0f, false, true, 22f, 10f)
                verticalLineTo(20f)
                arcTo(2f, 2f, 0f, false, true, 20f, 22f)
                horizontalLineTo(10f)
                arcTo(2f, 2f, 0f, false, true, 8f, 20f)
                verticalLineTo(10f)
                arcTo(2f, 2f, 0f, false, true, 10f, 8f)
                close()
                moveTo(4f, 16f)
                curveTo(2.9f, 16f, 2f, 15.1f, 2f, 14f)
                verticalLineTo(4f)
                curveTo(2f, 2.9f, 2.9f, 2f, 4f, 2f)
                horizontalLineTo(14f)
                curveTo(15.1f, 2f, 16f, 2.9f, 16f, 4f)
            }
        }
    }

    val Edit: ImageVector by lazy {
        strokeIcon("Edit") {
            strokePath {
                moveTo(12f, 20f); horizontalLineTo(21f)
                moveTo(16.5f, 3.5f)
                arcTo(2.12f, 2.12f, 0f, false, true, 19.5f, 6.5f)
                lineTo(7f, 19f)
                lineTo(3f, 20f)
                lineTo(4f, 16f)
                close()
            }
        }
    }

    val FolderOpen: ImageVector by lazy {
        strokeIcon("FolderOpen") {
            strokePath {
                moveTo(6f, 14f)
                lineTo(7.5f, 11.1f)
                arcTo(2f, 2f, 0f, false, true, 9.24f, 10f)
                horizontalLineTo(20f)
                arcTo(2f, 2f, 0f, false, true, 21.94f, 12.5f)
                lineTo(20.4f, 18.5f)
                arcTo(2f, 2f, 0f, false, true, 18.45f, 20f)
                horizontalLineTo(4f)
                arcTo(2f, 2f, 0f, false, true, 2f, 18f)
                verticalLineTo(5f)
                arcTo(2f, 2f, 0f, false, true, 4f, 3f)
                horizontalLineTo(7.9f)
                arcTo(2f, 2f, 0f, false, true, 9.59f, 3.9f)
                lineTo(10.4f, 5.1f)
                arcTo(2f, 2f, 0f, false, false, 12.07f, 6f)
                horizontalLineTo(18f)
                arcTo(2f, 2f, 0f, false, true, 20f, 8f)
                verticalLineTo(10f)
            }
        }
    }

    val ArrowLeft: ImageVector by lazy {
        strokeIcon("ArrowLeft") {
            strokePath {
                moveTo(19f, 12f)
                horizontalLineTo(5f)
                moveTo(12f, 19f)
                lineTo(5f, 12f)
                lineTo(12f, 5f)
            }
        }
    }

    val Bluetooth: ImageVector by lazy {
        strokeIcon("Bluetooth") {
            strokePath {
                moveTo(6.5f, 6.5f)
                lineTo(17.5f, 17.5f)
                lineTo(12f, 22f)
                verticalLineTo(2f)
                lineTo(17.5f, 6.5f)
                lineTo(6.5f, 17.5f)
            }
        }
    }

    val ChannelToday: ImageVector by lazy {
        strokeIcon("ChannelToday", strokeWidth = 1.9f) {
            strokePath(strokeWidth = 1.9f) {
                moveTo(3.5f, 16.8f)
                horizontalLineTo(20.5f)
                moveTo(7.2f, 16.8f)
                arcTo(4.8f, 4.8f, 0f, false, true, 16.8f, 16.8f)
                moveTo(12f, 6.8f)
                verticalLineTo(9f)
                moveTo(6.8f, 9.2f)
                lineTo(8.2f, 10.6f)
                moveTo(17.2f, 9.2f)
                lineTo(15.8f, 10.6f)
            }
            strokePath(strokeWidth = 0f, fill = SolidColor(Color.Black)) {
                circle(12f, 14.2f, 1.4f)
            }
        }
    }

    val ChannelCourses: ImageVector by lazy {
        strokeIcon("ChannelCourses", strokeWidth = 1.9f) {
            strokePath(strokeWidth = 1.9f) {
                moveTo(4.5f, 18.2f)
                horizontalLineTo(19.5f)
                moveTo(5.5f, 12.2f)
                horizontalLineTo(8.5f)
                verticalLineTo(18.2f)
                horizontalLineTo(5.5f)
                close()
                moveTo(10.5f, 6.8f)
                horizontalLineTo(13.5f)
                verticalLineTo(18.2f)
                horizontalLineTo(10.5f)
                close()
                moveTo(15.5f, 9.8f)
                horizontalLineTo(18.5f)
                verticalLineTo(18.2f)
                horizontalLineTo(15.5f)
                close()
            }
        }
    }

    val ChannelSegments: ImageVector by lazy {
        strokeIcon("ChannelSegments", strokeWidth = 1.9f) {
            strokePath(strokeWidth = 1.9f) {
                moveTo(3.5f, 17.8f)
                lineTo(9f, 9.2f)
                lineTo(13.1f, 14.3f)
                lineTo(16f, 10.7f)
                lineTo(20.5f, 17.8f)
                close()
            }
            strokePath(strokeWidth = 0f, fill = SolidColor(Color.Black)) {
                circle(16.8f, 6.6f, 1.7f)
            }
        }
    }

    val ChannelCalendar: ImageVector by lazy {
        strokeIcon("ChannelCalendar", strokeWidth = 1.9f) {
            strokePath(strokeWidth = 1.9f) {
                moveTo(6.5f, 5.5f)
                horizontalLineTo(17.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 20f, 8f)
                verticalLineTo(17.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 17.5f, 20f)
                horizontalLineTo(6.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 4f, 17.5f)
                verticalLineTo(8f)
                arcTo(2.5f, 2.5f, 0f, false, true, 6.5f, 5.5f)
                close()
                moveTo(4f, 10f)
                horizontalLineTo(20f)
                moveTo(8.5f, 3.6f)
                verticalLineTo(6.6f)
                moveTo(15.5f, 3.6f)
                verticalLineTo(6.6f)
            }
            strokePath(strokeWidth = 0f, fill = SolidColor(Color.Black)) {
                circle(12f, 14.6f, 1.5f)
            }
        }
    }

    val ChannelActivities: ImageVector by lazy {
        strokeIcon("ChannelActivities", strokeWidth = 1.9f) {
            strokePath(strokeWidth = 1.9f) {
                moveTo(3.2f, 13f)
                horizontalLineTo(7.2f)
                lineTo(9.6f, 7.2f)
                lineTo(13.5f, 17.8f)
                lineTo(16f, 13f)
                horizontalLineTo(20.8f)
            }
        }
    }

    val ChannelPerformance: ImageVector by lazy {
        strokeIcon("ChannelPerformance", strokeWidth = 1.9f) {
            strokePath(strokeWidth = 1.9f) {
                moveTo(4f, 18.5f)
                horizontalLineTo(20f)
                moveTo(5.5f, 15.2f)
                lineTo(9.7f, 10.8f)
                lineTo(13.1f, 13.4f)
                lineTo(18.5f, 7f)
            }
            strokePath(strokeWidth = 0f, fill = SolidColor(Color.Black)) {
                circle(18.5f, 7f, 1.6f)
            }
        }
    }

    /** Diana delta spec v2: Standard HUD 3-region wireframe icon (1.6dp round-cap stroke). */
    val HudStandardView: ImageVector by lazy {
        strokeIcon("HudStandardView", strokeWidth = 1.6f) {
            strokePath(strokeWidth = 1.6f) {
                moveTo(6f, 4f)
                horizontalLineTo(18f)
                arcTo(3f, 3f, 0f, false, true, 21f, 7f)
                verticalLineTo(17f)
                arcTo(3f, 3f, 0f, false, true, 18f, 20f)
                horizontalLineTo(6f)
                arcTo(3f, 3f, 0f, false, true, 3f, 17f)
                verticalLineTo(7f)
                arcTo(3f, 3f, 0f, false, true, 6f, 4f)
                close()
                moveTo(6.5f, 8.5f)
                horizontalLineTo(11.5f)
                circle(16.5f, 11f, 2.2f)
                moveTo(6.5f, 16.5f)
                horizontalLineTo(17.5f)
            }
        }
    }

    /** Diana delta spec v2: Minimal HUD viewfinder/focus icon (1.6dp round-cap stroke). */
    val HudMinimalView: ImageVector by lazy {
        strokeIcon("HudMinimalView", strokeWidth = 1.6f) {
            strokePath(strokeWidth = 1.6f) {
                moveTo(4f, 9f)
                verticalLineTo(6.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 6.5f, 4f)
                horizontalLineTo(9f)
                moveTo(15f, 4f)
                horizontalLineTo(17.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 20f, 6.5f)
                verticalLineTo(9f)
                moveTo(20f, 15f)
                verticalLineTo(17.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 17.5f, 20f)
                horizontalLineTo(15f)
                moveTo(9f, 20f)
                horizontalLineTo(6.5f)
                arcTo(2.5f, 2.5f, 0f, false, true, 4f, 17.5f)
                verticalLineTo(15f)
                circle(12f, 12f, 3f)
            }
        }
    }

    /** Pure vector filled heart (replaces system emoji / text glyph in cockpit HUD). */
    val HeartFilled: ImageVector by lazy {
        strokeIcon("HeartFilled", strokeWidth = 0f) {
            strokePath(strokeWidth = 0f, fill = SolidColor(Color.Black)) {
                moveTo(12f, 20.4f)
                curveTo(11.7f, 20.4f, 11.4f, 20.3f, 11.2f, 20.1f)
                curveTo(6.1f, 15.7f, 3f, 12.6f, 3f, 8.8f)
                curveTo(3f, 6.1f, 5.1f, 4f, 7.7f, 4f)
                curveTo(9.3f, 4f, 10.8f, 4.8f, 12f, 6.2f)
                curveTo(13.2f, 4.8f, 14.7f, 4f, 16.3f, 4f)
                curveTo(18.9f, 4f, 21f, 6.1f, 21f, 8.8f)
                curveTo(21f, 12.6f, 17.9f, 15.7f, 12.8f, 20.1f)
                curveTo(12.6f, 20.3f, 12.3f, 20.4f, 12f, 20.4f)
                close()
            }
        }
    }

    /** Pure vector bolt icon for local pacers (replaces ⚡ emoji). */
    val Zap: ImageVector by lazy {
        strokeIcon("Zap", strokeWidth = 1.6f) {
            strokePath(strokeWidth = 1.6f, fill = SolidColor(Color.Black)) {
                moveTo(13f, 2f)
                lineTo(4.5f, 13.2f)
                horizontalLineTo(11.5f)
                lineTo(10.5f, 22f)
                lineTo(19.5f, 10.8f)
                horizontalLineTo(12.5f)
                close()
            }
        }
    }

    /** Pure vector rounded stop square (replaces ■ glyph in HoldToEndButton). */
    val StopSquare: ImageVector by lazy {
        strokeIcon("StopSquare", strokeWidth = 0f) {
            strokePath(strokeWidth = 0f, fill = SolidColor(Color.Black)) {
                moveTo(7f, 5f)
                horizontalLineTo(17f)
                arcTo(2f, 2f, 0f, false, true, 19f, 7f)
                verticalLineTo(17f)
                arcTo(2f, 2f, 0f, false, true, 17f, 19f)
                horizontalLineTo(7f)
                arcTo(2f, 2f, 0f, false, true, 5f, 17f)
                verticalLineTo(7f)
                arcTo(2f, 2f, 0f, false, true, 7f, 5f)
                close()
            }
        }
    }
}

@Composable
fun WorkbenchIcon(
    imageVector: ImageVector,
    contentDescription: String? = null,
    modifier: Modifier = Modifier,
    tint: Color = LocalContentColor.current,
    size: Dp = 16.dp
) {
    Icon(
        imageVector = imageVector,
        contentDescription = contentDescription,
        tint = tint,
        modifier = modifier.size(size)
    )
}
