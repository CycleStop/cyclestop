package cn.cyclestop.cyclekit.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceMetricsCollectorTest {

    @Test
    fun oppoPadMini960x640LandscapeAndPortraitAreExact1xBaseline() {
        assertEquals(1.00f, DeviceMetricsCollector.computeRecommendedScaleFactor(960f, 640f), 0.0001f)
        assertEquals(1.00f, DeviceMetricsCollector.computeRecommendedScaleFactor(640f, 960f), 0.0001f)
    }

    @Test
    fun largerTabletsScaleProportionallyAndClampAtMax128x() {
        assertEquals(1.25f, DeviceMetricsCollector.computeRecommendedScaleFactor(1200f, 800f), 0.0001f)
        assertEquals(1.28f, DeviceMetricsCollector.computeRecommendedScaleFactor(1600f, 1000f), 0.0001f)
    }

    @Test
    fun smallerSplitScreenAndInvalidDimensionsClampAt1x() {
        assertEquals(1.00f, DeviceMetricsCollector.computeRecommendedScaleFactor(420f, 640f), 0.0001f)
        assertEquals(1.00f, DeviceMetricsCollector.computeRecommendedScaleFactor(0f, 640f), 0.0001f)
        assertEquals(1.00f, DeviceMetricsCollector.computeRecommendedScaleFactor(Float.NaN, 640f), 0.0001f)
    }
}
