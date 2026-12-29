package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.catalog.CloudPlannedWorkoutSummary
import cn.cyclestop.cyclekit.catalog.PlannedScheduleItem
import cn.cyclestop.cyclekit.catalog.TodayStatusSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class HomeTodayModelTest {

    private val today = LocalDate.of(2026, 12, 21)

    @Test
    fun resolvesAllFiveTodayScenariosAccurately() {
        val scheduledOne = listOf(
            TodaySessionCardItem(
                id = "s1",
                title = "甜区巡航",
                durationSeconds = 3600,
                estimatedLoad = 74,
                workoutId = "wk-1",
                completed = false,
                isRestDay = false,
                sourceLabel = "云端今日排期",
            ),
        )
        val restOnly = listOf(
            TodaySessionCardItem(
                id = "r1",
                title = "主动恢复休息日",
                durationSeconds = 0,
                estimatedLoad = 0,
                workoutId = null,
                completed = false,
                isRestDay = true,
                sourceLabel = "云端今日排期",
            ),
        )
        val allCompleted = listOf(scheduledOne.first().copy(completed = true))

        // 1. Normal scheduled plan(s)
        assertEquals(
            TodayScenarioState.SCHEDULED_PLANS,
            TodayHomeModel.resolveScenario(scheduledOne, hasPendingUploadRide = false, isOnline = true, isAuthenticated = true),
        )
        // 2. Explicit rest day
        assertEquals(
            TodayScenarioState.REST_DAY,
            TodayHomeModel.resolveScenario(restOnly, hasPendingUploadRide = false, isOnline = true, isAuthenticated = true),
        )
        // 3. Unscheduled free day (online + authenticated)
        assertEquals(
            TodayScenarioState.UNSCHEDULED_FREE,
            TodayHomeModel.resolveScenario(emptyList(), hasPendingUploadRide = false, isOnline = true, isAuthenticated = true),
        )
        // 4a. Post-ride pending upload takes precedence
        assertEquals(
            TodayScenarioState.POST_RIDE_COMPLETED,
            TodayHomeModel.resolveScenario(scheduledOne, hasPendingUploadRide = true, isOnline = true, isAuthenticated = true),
        )
        // 4b. All today's planned workouts completed
        assertEquals(
            TodayScenarioState.POST_RIDE_COMPLETED,
            TodayHomeModel.resolveScenario(allCompleted, hasPendingUploadRide = false, isOnline = true, isAuthenticated = true),
        )
        // 5. Offline or unauthenticated guest without plans
        assertEquals(
            TodayScenarioState.OFFLINE_OR_GUEST,
            TodayHomeModel.resolveScenario(emptyList(), hasPendingUploadRide = false, isOnline = false, isAuthenticated = true),
        )
        assertEquals(
            TodayScenarioState.OFFLINE_OR_GUEST,
            TodayHomeModel.resolveScenario(emptyList(), hasPendingUploadRide = false, isOnline = true, isAuthenticated = false),
        )
    }

    @Test
    fun buildsMultiSessionTodayListAndSevenDayStripFromCloudScheduleWithLocalFallback() {
        val cloudSnap = TodayStatusSnapshot(
            ownerScope = "u1",
            dayIso = "2026-12-21",
            schedule14d = listOf(
                CloudPlannedWorkoutSummary(
                    id = "c1",
                    dayIso = "2026-12-21",
                    title = "晨间有氧",
                    workoutId = "wk-a",
                    estimatedLoad = 45,
                    durationSeconds = 2700,
                ),
                CloudPlannedWorkoutSummary(
                    id = "c2",
                    dayIso = "2026-12-21",
                    title = "晚间阈值",
                    workoutId = "wk-b",
                    estimatedLoad = 57,
                    durationSeconds = 3600,
                ),
                CloudPlannedWorkoutSummary(
                    id = "c3",
                    dayIso = "2026-12-22",
                    title = "休息日",
                    estimatedLoad = 0,
                    isRestDay = true,
                ),
                CloudPlannedWorkoutSummary(
                    id = "c4",
                    dayIso = "2026-12-23",
                    title = "爬坡间歇",
                    estimatedLoad = 82,
                    durationSeconds = 4200,
                    completed = true,
                ),
            ),
        )
        val localFallback = listOf(
            PlannedScheduleItem(
                dateIso = "2026-12-24",
                workoutId = "wk-local",
                title = "本地节奏课",
                durationSeconds = 3000,
                estimatedLoadPoints = 60,
            ),
        )

        val todayList = TodayHomeModel.buildTodaySessions(cloudSnap, localFallback, today)
        assertEquals(2, todayList.size)
        assertEquals("晨间有氧", todayList[0].title)
        assertEquals("晚间阈值", todayList[1].title)

        val strip = TodayHomeModel.buildSevenDayStrip(cloudSnap, localFallback, today)
        assertEquals(7, strip.size)
        assertTrue(strip[0].isToday)
        assertEquals("今天", strip[0].weekdayLabelZh)
        assertEquals(102, strip[0].totalLoad)
        assertEquals(2, strip[0].plannedCount)
        assertFalse(strip[0].isRestDay)

        assertTrue(strip[1].isRestDay)
        assertEquals(0, strip[1].totalLoad)

        assertTrue(strip[2].allCompleted)
        assertEquals(82, strip[2].totalLoad)

        // Day 4 falls back cleanly to local schedule
        assertEquals(60, strip[3].totalLoad)
        assertEquals(1, strip[3].plannedCount)

        // Calendar URL encodes valid ISO date focus param and ignores invalid strings
        val urlWithDate = EmbeddedPlatformUrls.calendarUrl(darkTheme = false, focusDateIso = "2026-12-23")
        assertTrue(urlWithDate.endsWith("/performance/calendar?embed=ipad&theme=light&date=2026-12-23"))
        val urlInvalid = EmbeddedPlatformUrls.calendarUrl(darkTheme = true, focusDateIso = "bad-date")
        assertTrue(urlInvalid.endsWith("/performance/calendar?embed=ipad&theme=dark"))
    }

    @Test
    fun formatsChineseEditorialDateResolvesInlineWorkoutsAndEliminatesLegacyLocalPlanCopy() {
        assertEquals("12月21日 · 周一 · 第 52 周", formatHomeEyebrowDate(LocalDate.of(2026, 12, 21)))

        val localFallback = listOf(
            PlannedScheduleItem(
                dateIso = "2026-12-21",
                workoutId = "wk-cache",
                title = "甜区巡航",
                durationSeconds = 3600,
                estimatedLoadPoints = 68,
            ),
        )
        val localSessions = TodayHomeModel.buildTodaySessions(null, localFallback, today)
        assertEquals(1, localSessions.size)
        assertFalse(localSessions.first().sourceLabel.contains("本地训练计划"))
        assertEquals("本地缓存课表", localSessions.first().sourceLabel)

        // Manual cloud workout without steps still resolves to a non-empty synthetic waveform
        val manualSession = TodaySessionCardItem(
            id = "manual-1",
            title = "自定义阈值课",
            durationSeconds = 3600,
            estimatedLoad = 74,
            workoutId = null,
            completed = false,
            isRestDay = false,
            sourceLabel = "今日已排期",
        )
        val resolved = TodayHomeModel.resolveDisplayWorkout(manualSession, emptyList(), ftpWatts = 240)
        assertEquals("planned:manual-1", resolved.id)
        assertEquals("自定义阈值课", resolved.title)
        assertEquals(3600, resolved.durationSeconds)
        assertEquals(74, resolved.estimatedLoadPoints)
        assertTrue("Expected non-empty structured steps for waveform", resolved.steps.size >= 5)
        assertTrue(resolved.rawJson.contains("\"schemaVersion\":1"))
    }
}
