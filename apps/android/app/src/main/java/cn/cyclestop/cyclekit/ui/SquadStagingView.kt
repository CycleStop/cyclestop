package cn.cyclestop.cyclekit.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.squad.ALPINE_LAKESIDE_ROUTE_IDENTITY
import cn.cyclestop.cyclekit.squad.LOCAL_PACER_COLOR
import cn.cyclestop.cyclekit.squad.SQUAD_PACER_MAX_WKG
import cn.cyclestop.cyclekit.squad.SQUAD_PACER_MIN_WKG
import cn.cyclestop.cyclekit.squad.SQUAD_SLOT_COLORS
import cn.cyclestop.cyclekit.squad.SquadConnectionState
import cn.cyclestop.cyclekit.squad.SquadKickRequest
import cn.cyclestop.cyclekit.squad.SquadKickTargetKind
import cn.cyclestop.cyclekit.squad.SquadMemberWire
import cn.cyclestop.cyclekit.squad.SquadPacerUpsertRequest
import cn.cyclestop.cyclekit.squad.SquadPacerWire
import cn.cyclestop.cyclekit.squad.SquadRideKind
import cn.cyclestop.cyclekit.squad.SquadRoomPhase
import cn.cyclestop.cyclekit.squad.SquadSetReadyRequest
import cn.cyclestop.cyclekit.squad.SquadSlotEntry
import cn.cyclestop.cyclekit.squad.SquadViewSnapshot
import cn.cyclestop.cyclekit.squad.buildSixSlotView
import cn.cyclestop.cyclekit.squad.clampSquadPacerWkg
import cn.cyclestop.cyclekit.squad.computePacerWatts
import cn.cyclestop.cyclekit.squad.evaluateSquadLaunchReadiness
import cn.cyclestop.cyclekit.squad.formatSquadRoomCode
import cn.cyclestop.cyclekit.squad.nextDefaultPacerWkg
import cn.cyclestop.cyclekit.squad.resolveEffectivePacerWeightKg
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import cn.cyclestop.cyclekit.ui.components.SceneAtmospherePicker
import cn.cyclestop.cyclekit.ui.components.SceneAtmospherePickerVariant
import cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

private sealed class PendingKickTarget {
    data class Member(val userId: String, val displayName: String) : PendingKickTarget()
    data class Pacer(val pacerId: String, val targetWkg: Double) : PendingKickTarget()
}

internal fun parseHexColorOrDefault(hex: String, fallback: Color): Color {
    val clean = hex.trim().removePrefix("#")
    val parsed = clean.toLongOrNull(16) ?: return fallback
    return when (clean.length) {
        6 -> Color(0xFF000000L or parsed)
        8 -> Color(parsed)
        else -> fallback
    }
}

/**
 * 1:1 Desktop parity of `SquadStagingView.tsx`:
 * - Large 6-digit formatted room code + one-tap clipboard copy
 * - 6-slot member / AI pacer (1.5–6.0 W/kg) / empty virtual slot grid
 * - Host 2-step confirmation for kicking a member or removing a pacer
 * - Personal ride mode setup (SIM segment vs structured workout) + hardware readiness strip
 * - Host launch readiness gate (`开始多人骑行`) & member ready toggle (`准备就绪 / 取消准备`)
 */
@Composable
fun SquadStagingView(
    view: SquadViewSnapshot,
    roomRoute: CatalogRoute?,
    roomRouteLabel: String,
    weightKg: Double,
    trainerConnected: Boolean,
    trainerName: String,
    hrConnected: Boolean,
    simSupported: Boolean,
    rideKind: SquadRideKind,
    onRideKindChange: (SquadRideKind) -> Unit,
    difficultyPercent: Int,
    onDifficultyChange: (Int) -> Unit,
    workouts: List<CatalogWorkout>,
    selectedWorkout: CatalogWorkout?,
    onSelectWorkout: (CatalogWorkout) -> Unit,
    ftpWatts: Int,
    intensityPercent: Int,
    onIntensityChange: (Int) -> Unit,
    workoutControlMode: String,
    onWorkoutControlModeChange: (String) -> Unit,
    selectedWeatherId: String? = null,
    onSelectWeatherId: ((String) -> Unit)? = null,
    isLowQuality: Boolean = false,
    squadError: String? = null,
    squadBusy: Boolean = false,
    onSetReady: (SquadSetReadyRequest) -> Unit,
    onUpsertPacer: (SquadPacerUpsertRequest) -> Unit,
    onKick: (SquadKickRequest) -> Unit,
    onStartRide: () -> Unit,
    onRequestLeave: () -> Unit,
    onOpenDevices: () -> Unit,
    modifier: Modifier = Modifier
) {
    val cs = CycleStopTheme.colors
    val clipboard = LocalClipboardManager.current
    val coroutineScope = rememberCoroutineScope()

    var copied by remember { mutableStateOf(false) }
    var infoNotice by remember { mutableStateOf<String?>(null) }
    var pendingKick by remember { mutableStateOf<PendingKickTarget?>(null) }
    val optimisticWkg = remember { mutableStateMapOf<String, Double>() }
    val pacerDebounceJobs = remember { mutableMapOf<String, Job>() }

    var prevMemberCount by remember { mutableIntStateOf(view.members.size) }
    var prevPacerCount by remember { mutableIntStateOf(view.pacers.size) }
    var lastActionWasSelfKick by remember { mutableStateOf(false) }

    // Clear optimistic overrides once server catches up
    LaunchedEffect(view.pacers) {
        val byId = view.pacers.associate { it.id to it.targetWkg }
        val toRemove = optimisticWkg.keys.filter { id ->
            val serverVal = byId[id]
            val localVal = optimisticWkg[id]
            serverVal == null || localVal == null || abs(serverVal - localVal) < 0.05
        }
        toRemove.forEach { optimisticWkg.remove(it) }
    }

    // Detect tail pacer auto-eviction when a new real rider joins
    LaunchedEffect(view.members.size, view.pacers.size) {
        if (view.members.size > prevMemberCount && view.pacers.size < prevPacerCount && !lastActionWasSelfKick) {
            infoNotice = "新队友加入，已自动移出末尾兔子"
            coroutineScope.launch {
                delay(4000L)
                infoNotice = null
            }
        }
        prevMemberCount = view.members.size
        prevPacerCount = view.pacers.size
        lastActionWasSelfKick = false
    }

    val effectiveWeight = resolveEffectivePacerWeightKg(weightKg)
    val isAlpineRoom = view.routeId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
    val effectiveRideKind = if (isAlpineRoom) SquadRideKind.WORKOUT else rideKind
    val localTrainerReady = if (effectiveRideKind == SquadRideKind.SEGMENT_SIM) {
        trainerConnected && simSupported
    } else {
        trainerConnected
    }
    val selfMember = view.members.firstOrNull { it.userId == view.selfUserId }
    val hostMember = view.members.firstOrNull { it.userId == view.hostUserId }
    val hostDisplayName = hostMember?.displayName?.ifBlank { "房主" } ?: "房主"

    val invalidFtp = ftpWatts !in 80..500
    val readiness = evaluateSquadLaunchReadiness(
        view = view,
        localTrainerReady = localTrainerReady,
        trainerConnected = trainerConnected,
        simSupported = simSupported,
        rideKind = effectiveRideKind,
        actionBusy = squadBusy,
        workoutInvalid = effectiveRideKind == SquadRideKind.WORKOUT && (selectedWorkout == null || invalidFtp)
    )
    val isSelfHost = readiness.isSelfHost
    val canAddPacerInRoom = isSelfHost &&
        !isAlpineRoom &&
        view.roomPhase == SquadRoomPhase.STAGING &&
        view.connectionState == SquadConnectionState.CONNECTED

    // Auto-unready & sync trainerReady / rideKind changes while in staging
    var prevRideKind by remember { mutableStateOf(effectiveRideKind) }
    var prevWorkoutId by remember { mutableStateOf(selectedWorkout?.id) }
    LaunchedEffect(
        view.roomPhase,
        view.connectionState,
        selfMember?.ready,
        selfMember?.trainerReady,
        selfMember?.rideKind,
        isSelfHost,
        localTrainerReady,
        effectiveRideKind,
        selectedWorkout?.id
    ) {
        if (
            view.roomPhase != SquadRoomPhase.STAGING ||
            view.connectionState != SquadConnectionState.CONNECTED ||
            selfMember == null
        ) {
            prevRideKind = effectiveRideKind
            prevWorkoutId = selectedWorkout?.id
            return@LaunchedEffect
        }
        val rideKindChanged = prevRideKind != effectiveRideKind
        val workoutChanged = prevWorkoutId != selectedWorkout?.id
        prevRideKind = effectiveRideKind
        prevWorkoutId = selectedWorkout?.id

        val needsAutoUnready = !isSelfHost && selfMember.ready &&
            (!localTrainerReady || rideKindChanged || workoutChanged)
        val needsMetaSync = selfMember.trainerReady != localTrainerReady ||
            selfMember.rideKind != effectiveRideKind

        if (needsAutoUnready || needsMetaSync) {
            val nextReady = if (needsAutoUnready) false else (!isSelfHost && selfMember.ready && localTrainerReady)
            onSetReady(
                SquadSetReadyRequest(
                    ready = nextReady,
                    trainerReady = localTrainerReady,
                    rideKind = effectiveRideKind
                )
            )
        }
    }

    val slots = remember(view.members, view.pacers) { buildSixSlotView(view.members, view.pacers) }
    val isReconnecting = view.connectionState == SquadConnectionState.RECONNECTING ||
        view.connectionState == SquadConnectionState.CONNECTING

    fun stepPacerWkg(pacer: SquadPacerWire, delta: Double) {
        if (!isSelfHost || view.roomPhase != SquadRoomPhase.STAGING || view.connectionState != SquadConnectionState.CONNECTED) {
            return
        }
        val base = optimisticWkg[pacer.id] ?: pacer.targetWkg
        val nextWkg = clampSquadPacerWkg(base + delta)
        if (abs(nextWkg - base) < 0.01) return
        optimisticWkg[pacer.id] = nextWkg
        pacerDebounceJobs[pacer.id]?.cancel()
        pacerDebounceJobs[pacer.id] = coroutineScope.launch {
            delay(150L)
            pacerDebounceJobs.remove(pacer.id)
            onUpsertPacer(
                SquadPacerUpsertRequest(
                    id = pacer.id,
                    slot = pacer.slot,
                    targetWkg = nextWkg
                )
            )
        }
    }

    Column(modifier = modifier.fillMaxWidth()) {
        // Header bar: Leave button | Title + Reconnecting pill | Large 6-digit Room Code + Copy
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Surface(
                color = cs.subtle,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier
                    .heightIn(min = 44.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.sm))
                    .clickable(onClick = onRequestLeave)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    WorkbenchIcon(WorkbenchIcons.ChevronLeft, tint = cs.ink, size = 14.dp)
                    Text("离开房间", color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "联机集结 · $roomRouteLabel",
                        color = cs.ink,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (isReconnecting) {
                        Surface(
                            color = cs.warnSoft,
                            shape = RoundedCornerShape(CycleStopRadii.pill)
                        ) {
                            Text(
                                text = "重连中…",
                                color = cs.warn,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp)
                            )
                        }
                    }
                }
            }

            // Large 6-digit code pill + one-tap copy
            Surface(
                color = cs.anchor,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.borderStrong)
            ) {
                Row(
                    modifier = Modifier.padding(start = 10.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("口令", color = cs.anchorMuted, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = view.roomCode?.let { formatSquadRoomCode(it) } ?: "------",
                        style = tabularStyle(
                            TextStyle(
                                color = cs.anchorInk,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Black,
                                letterSpacing = 1.5.sp
                            )
                        )
                    )
                    Surface(
                        color = if (copied) cs.ok else cs.anchorGhost,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier
                            .heightIn(min = 36.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .clickable(enabled = !view.roomCode.isNullOrBlank()) {
                                val code = view.roomCode ?: return@clickable
                                clipboard.setText(AnnotatedString(code))
                                copied = true
                                coroutineScope.launch {
                                    delay(1500L)
                                    copied = false
                                }
                            }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            WorkbenchIcon(
                                imageVector = if (copied) WorkbenchIcons.Check else WorkbenchIcons.Copy,
                                tint = Color.White,
                                size = 13.dp
                            )
                            Text(
                                text = if (copied) "已复制" else "复制",
                                color = Color.White,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }
            }
        }
        HorizontalDivider(color = cs.divider)

        // Scrollable body
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            // Route summary & progress bar
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "共享路线：$roomRouteLabel",
                            color = cs.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (roomRoute != null) {
                            val distKm = String.format(Locale.US, "%.1f", roomRoute.distanceMeters / 1000.0)
                            val ascentM = roomRoute.elevationGainMeters.roundToInt()
                            val avgGrade = String.format(Locale.US, "%.1f", roomRoute.avgGradePct)
                            Text(
                                text = "$distKm km · +${ascentM} m · 均坡 $avgGrade%",
                                style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 11.sp))
                            )
                        }
                    }
                    Text(
                        text = "真人 ${readiness.onlineMembers.size} 人 · 兔子 ${view.pacers.size} 只 · 就位 ${readiness.readyNonHostCount}/${readiness.nonHostOnlineMembers.size}",
                        style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp, fontWeight = FontWeight.SemiBold))
                    )
                }
            }

            if (!infoNotice.isNullOrBlank()) {
                Surface(
                    color = cs.infoSoft,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    border = BorderStroke(1.dp, cs.infoBorder.copy(alpha = 0.4f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = infoNotice.orEmpty(),
                        color = cs.info,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                    )
                }
            }

            // 6-slot grid header
            Text(
                text = "车手席位（上限 6 人 · 真人进房自动顶替末尾兔子）",
                color = cs.ink2,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )

            // 3-column x 2-row 6-slot grid (aligned with design SSOT .squad-seat-grid, saves ~100dp height)
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                slots.chunked(3).forEach { rowSlots ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        rowSlots.forEach { entry ->
                            Box(modifier = Modifier.weight(1f)) {
                                when (entry) {
                                    is SquadSlotEntry.Member -> StagingMemberSlotCard(
                                        slot = entry.slot,
                                        member = entry.member,
                                        isSelf = entry.member.userId == view.selfUserId,
                                        isHost = entry.member.userId == view.hostUserId,
                                        isSelfHost = isSelfHost,
                                        actionBusy = squadBusy,
                                        onRequestKick = {
                                            pendingKick = PendingKickTarget.Member(
                                                userId = entry.member.userId,
                                                displayName = entry.member.displayName
                                            )
                                        }
                                    )
                                    is SquadSlotEntry.Pacer -> {
                                        val displayWkg = optimisticWkg[entry.pacer.id] ?: entry.pacer.targetWkg
                                        StagingPacerSlotCard(
                                            slot = entry.slot,
                                            pacer = entry.pacer,
                                            displayWkg = displayWkg,
                                            estimatedWatts = computePacerWatts(displayWkg, effectiveWeight),
                                            isSelfHost = isSelfHost,
                                            canEdit = isSelfHost &&
                                                view.roomPhase == SquadRoomPhase.STAGING &&
                                                view.connectionState == SquadConnectionState.CONNECTED,
                                            actionBusy = squadBusy,
                                            onDecrement = { stepPacerWkg(entry.pacer, -0.1) },
                                            onIncrement = { stepPacerWkg(entry.pacer, +0.1) },
                                            onRequestRemove = {
                                                pendingKick = PendingKickTarget.Pacer(
                                                    pacerId = entry.pacer.id,
                                                    targetWkg = displayWkg
                                                )
                                            }
                                        )
                                    }
                                    is SquadSlotEntry.Empty -> StagingEmptySlotCard(
                                        slot = entry.slot,
                                        canAddPacer = canAddPacerInRoom,
                                        actionBusy = squadBusy,
                                        onAddPacer = {
                                            val defaultWkg = nextDefaultPacerWkg(view.pacers)
                                            onUpsertPacer(
                                                SquadPacerUpsertRequest(
                                                    slot = entry.slot,
                                                    targetWkg = defaultWkg
                                                )
                                            )
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Personal ride setup bar
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    // Optional world-driven scene atmosphere selector (Host edits; Member readonly badge; 48dp touch target)
                    val weatherWorldId = roomRoute?.worldId ?: roomRoute?.segmentId ?: view.routeId
                    val weatherSpec = SceneWeatherCatalog.specForWorld(weatherWorldId)
                    if (weatherSpec != null && weatherSpec.options.size >= 2) {
                        val effectiveWeatherId = SceneWeatherCatalog.resolveWeatherIdForWorld(
                            weatherWorldId,
                            view.sceneAtmosphereId ?: selectedWeatherId,
                        ) ?: weatherSpec.defaultOptionId
                        if (view.isSelfHost && onSelectWeatherId != null) {
                            SceneAtmospherePicker(
                                spec = weatherSpec,
                                selectedId = effectiveWeatherId,
                                variant = SceneAtmospherePickerVariant.COMPACT,
                                isLowQuality = isLowQuality,
                                onSelect = { opt -> onSelectWeatherId(opt.id) },
                            )
                        } else {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(weatherSpec.dimensionTitleZh, color = cs.ink, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                    Text("8 秒倒数齐发后，全队以同一场景氛围进入 3D 画面", color = cs.ink3, fontSize = 10.5.sp)
                                }
                                SceneAtmospherePicker(
                                    spec = weatherSpec,
                                    selectedId = effectiveWeatherId,
                                    variant = SceneAtmospherePickerVariant.READONLY_BADGE,
                                    readOnlySuffix = "房主设定",
                                )
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("我的本次骑法", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                            Text(
                                text = if (isAlpineRoom) {
                                    "沿湖默认路线仅支持结构化训练课伴骑"
                                } else {
                                    "发车前可切换，已就位时切换会自动取消就位"
                                },
                                color = cs.ink3,
                                fontSize = 11.sp
                            )
                        }
                        if (!isAlpineRoom) {
                            StagingSegmentedChoice(
                                leftLabel = "SIM 赛段",
                                rightLabel = "我的训练课",
                                leftSelected = effectiveRideKind == SquadRideKind.SEGMENT_SIM,
                                onSelectLeft = { onRideKindChange(SquadRideKind.SEGMENT_SIM) },
                                onSelectRight = { onRideKindChange(SquadRideKind.WORKOUT) }
                            )
                        }
                    }

                    if (effectiveRideKind == SquadRideKind.SEGMENT_SIM) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "坡度模拟难度（联机齐发统一从 200 m 引道起跑）",
                                    color = cs.ink2,
                                    fontSize = 11.sp
                                )
                                Text(
                                    text = "$difficultyPercent%",
                                    style = tabularStyle(TextStyle(color = cs.red, fontSize = 13.sp, fontWeight = FontWeight.ExtraBold))
                                )
                            }
                            Slider(
                                value = difficultyPercent.toFloat(),
                                onValueChange = { raw ->
                                    val snapped = ((raw / 5f).roundToInt() * 5).coerceIn(0, 100)
                                    onDifficultyChange(snapped)
                                },
                                valueRange = 0f..100f,
                                steps = 19,
                                colors = SliderDefaults.colors(
                                    thumbColor = cs.red,
                                    activeTrackColor = cs.red,
                                    inactiveTrackColor = cs.subtleHover
                                )
                            )
                        }
                    } else {
                        // Workout quick selector + intensity + ERG/FREE_RIDE
                        // P2-5: Always pin selectedWorkout at the front so it is never truncated by take(12).
                        val displayedWorkouts = remember(workouts, selectedWorkout?.id) {
                            val pinned = selectedWorkout
                            if (pinned != null) {
                                (listOf(pinned) + workouts.filter { it.id != pinned.id }).take(12)
                            } else {
                                workouts.take(12)
                            }
                        }
                        if (displayedWorkouts.isNotEmpty()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                displayedWorkouts.forEach { wk ->
                                    val selected = wk.id == selectedWorkout?.id
                                    Surface(
                                        color = if (selected) cs.anchor else cs.subtle,
                                        shape = RoundedCornerShape(CycleStopRadii.pill),
                                        border = BorderStroke(1.dp, if (selected) cs.anchor else cs.border),
                                        modifier = Modifier
                                            .heightIn(min = 38.dp)
                                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                                            .clickable { onSelectWorkout(wk) }
                                    ) {
                                        Box(
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(
                                                text = "${wk.title} (${(wk.durationSeconds / 60).coerceAtLeast(1)}m · 负荷 ${wk.estimatedLoadPoints})",
                                                color = if (selected) cs.anchorInk else cs.ink,
                                                fontSize = 11.sp,
                                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                                maxLines = 1
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "FTP $ftpWatts W · 强度 $intensityPercent%",
                                style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold))
                            )
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                OutlinedButton(
                                    onClick = { onIntensityChange((intensityPercent - 5).coerceIn(50, 150)) },
                                    enabled = intensityPercent > 50,
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                    modifier = Modifier.heightIn(min = 36.dp)
                                ) {
                                    Text("−5%", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                                OutlinedButton(
                                    onClick = { onIntensityChange((intensityPercent + 5).coerceIn(50, 150)) },
                                    enabled = intensityPercent < 150,
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                    modifier = Modifier.heightIn(min = 36.dp)
                                ) {
                                    Text("+5%", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                                StagingSegmentedChoice(
                                    leftLabel = "ERG",
                                    rightLabel = "FreeRide",
                                    leftSelected = !workoutControlMode.equals("free_ride", ignoreCase = true),
                                    onSelectLeft = { onWorkoutControlModeChange("erg") },
                                    onSelectRight = { onWorkoutControlModeChange("free_ride") }
                                )
                            }
                        }
                    }

                    // Hardware readiness strip
                    Surface(
                        color = if (localTrainerReady) cs.okSoft else cs.warnSoft,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        border = BorderStroke(
                            1.dp,
                            if (localTrainerReady) cs.ok.copy(alpha = 0.35f) else cs.warn.copy(alpha = 0.45f)
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .clickable(onClick = onOpenDevices)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = when {
                                    !trainerConnected -> "智能骑行台未连接（点击此处一键连接）"
                                    effectiveRideKind == SquadRideKind.SEGMENT_SIM && !simSupported -> "当前骑行台不支持 SIM 实时变坡"
                                    else -> "${if (effectiveRideKind == SquadRideKind.SEGMENT_SIM) "SIM 变坡已就绪" else "骑行台已就绪"} · $trainerName${if (hrConnected) " · 心率已连" else ""}"
                                },
                                color = if (localTrainerReady) cs.ok else cs.warn,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                text = "设备 ›",
                                color = if (localTrainerReady) cs.ok else cs.warn,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }
            }

            if (!squadError.isNullOrBlank()) {
                Surface(
                    color = cs.redSoft,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    border = BorderStroke(1.dp, cs.redBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = squadError,
                        color = cs.red,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                    )
                }
            }
        }

        HorizontalDivider(color = cs.divider)

        // Footer bar: Host launch vs Member ready toggle
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (isSelfHost) {
                Text(
                    text = if (readiness.canStart) {
                        if (readiness.nonHostOnlineMembers.isEmpty()) {
                            "硬件已就绪 · 可直接发车"
                        } else {
                            "硬件已就绪 · 全员已就位（${readiness.readyNonHostCount}/${readiness.nonHostOnlineMembers.size}）"
                        }
                    } else {
                        readiness.disabledReason.orEmpty()
                    },
                    color = if (readiness.canStart) cs.ok else cs.ink2,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .weight(1f)
                        .padding(end = 12.dp)
                )
                Button(
                    onClick = onStartRide,
                    enabled = readiness.canStart,
                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    WorkbenchIcon(WorkbenchIcons.Play, tint = cs.redInk, size = 15.dp)
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = if (readiness.canStart) "开始多人骑行" else (readiness.disabledReason ?: "等待就位"),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            } else {
                val isSelfReady = selfMember?.ready == true
                Button(
                    onClick = {
                        onSetReady(
                            SquadSetReadyRequest(
                                ready = !isSelfReady,
                                trainerReady = localTrainerReady,
                                rideKind = effectiveRideKind
                            )
                        )
                    },
                    enabled = localTrainerReady &&
                        view.connectionState == SquadConnectionState.CONNECTED &&
                        !squadBusy &&
                        view.roomPhase == SquadRoomPhase.STAGING,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (isSelfReady) cs.ok else cs.red,
                        contentColor = Color.White
                    ),
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    if (isSelfReady) {
                        WorkbenchIcon(WorkbenchIcons.Check, tint = Color.White, size = 15.dp)
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("已就位（取消准备）", fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    } else if (!localTrainerReady) {
                        Text(
                            text = if (!trainerConnected) "请先连接骑行台" else "当前骑行台不支持 SIM 变坡",
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold
                        )
                    } else {
                        Text("准备就绪", fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    }
                }
                Text(
                    text = "等待房主「$hostDisplayName」发车…",
                    color = cs.ink2,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = 12.dp)
                )
            }
        }
    }

    // 2-step host kick / pacer remove confirmation dialog
    val activeKick = pendingKick
    if (activeKick != null) {
        AlertDialog(
            onDismissRequest = { pendingKick = null },
            title = {
                Text(
                    text = when (activeKick) {
                        is PendingKickTarget.Member -> "移出成员"
                        is PendingKickTarget.Pacer -> "移除配速兔子"
                    },
                    fontWeight = FontWeight.Bold
                )
            },
            text = {
                Text(
                    text = when (activeKick) {
                        is PendingKickTarget.Member -> "确认将「${activeKick.displayName}」移出本房间？对方将退出集结。"
                        is PendingKickTarget.Pacer -> "确认移除「${String.format(Locale.US, "%.1f", activeKick.targetWkg)} W/kg 配速兔子」？"
                    }
                )
            },
            dismissButton = {
                TextButton(onClick = { pendingKick = null }) {
                    Text("取消")
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        pendingKick = null
                        lastActionWasSelfKick = true
                        when (activeKick) {
                            is PendingKickTarget.Member -> onKick(
                                SquadKickRequest(
                                    targetKind = SquadKickTargetKind.MEMBER,
                                    targetId = activeKick.userId
                                )
                            )
                            is PendingKickTarget.Pacer -> onKick(
                                SquadKickRequest(
                                    targetKind = SquadKickTargetKind.PACER,
                                    targetId = activeKick.pacerId
                                )
                            )
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk)
                ) {
                    Text(if (activeKick is PendingKickTarget.Member) "确认移出" else "确认移除")
                }
            }
        )
    }
}

@Composable
private fun StagingMemberSlotCard(
    slot: Int,
    member: SquadMemberWire,
    isSelf: Boolean,
    isHost: Boolean,
    isSelfHost: Boolean,
    actionBusy: Boolean,
    onRequestKick: () -> Unit
) {
    val cs = CycleStopTheme.colors
    val slotColor = parseHexColorOrDefault(
        SQUAD_SLOT_COLORS.getOrElse(slot) { SQUAD_SLOT_COLORS.first() },
        cs.info
    )
    val statusText = when {
        isHost -> if (member.trainerReady) "★ 房主就绪" else "⚠ 请先连接骑行台"
        !member.online -> "离线重连中"
        member.ready && member.trainerReady -> "✓ 已就位"
        !member.trainerReady -> "等待连接骑行台"
        else -> "未就位"
    }
    val statusColor = when {
        isHost -> if (member.trainerReady) cs.ok else cs.warn
        member.online && member.ready && member.trainerReady -> cs.ok
        else -> cs.ink3
    }

    Surface(
        color = if (isSelf) cs.card else cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(if (isSelf) 1.5.dp else 1.dp, if (isSelf) slotColor else cs.border),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 78.dp)
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .background(slotColor, CircleShape)
                    )
                    Text(
                        text = member.displayName,
                        color = cs.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (isSelf) {
                        SlotMiniTag("我", cs.subtle, cs.ink2)
                    }
                    if (isHost) {
                        SlotMiniTag("房主", cs.redSoft, cs.red)
                    }
                }
                if (isSelfHost && !isSelf) {
                    Surface(
                        color = cs.redSoft,
                        shape = RoundedCornerShape(CycleStopRadii.xs),
                        modifier = Modifier
                            .clip(RoundedCornerShape(CycleStopRadii.xs))
                            .clickable(enabled = !actionBusy, onClick = onRequestKick)
                    ) {
                        Text(
                            text = "踢出",
                            color = cs.red,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp)
                        )
                    }
                }
            }
            Text(
                text = "${if (member.rideKind == SquadRideKind.WORKOUT) "训练课" else "SIM 赛段"} · ${if (member.trainerReady) "骑行台已连" else "未连骑行台"}",
                color = cs.ink3,
                fontSize = 10.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = statusText,
                color = statusColor,
                fontSize = 10.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun StagingPacerSlotCard(
    slot: Int,
    pacer: SquadPacerWire,
    displayWkg: Double,
    estimatedWatts: Int,
    isSelfHost: Boolean,
    canEdit: Boolean,
    actionBusy: Boolean,
    onDecrement: () -> Unit,
    onIncrement: () -> Unit,
    onRequestRemove: () -> Unit
) {
    val cs = CycleStopTheme.colors
    val pacerAccent = parseHexColorOrDefault(LOCAL_PACER_COLOR, cs.info)
    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, pacerAccent.copy(alpha = 0.5f)),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 78.dp)
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("⚡", color = pacerAccent, fontSize = 12.sp, fontWeight = FontWeight.Black)
                    Text("配速兔子", color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                }
                if (isSelfHost) {
                    Surface(
                        color = cs.redSoft,
                        shape = RoundedCornerShape(CycleStopRadii.xs),
                        modifier = Modifier
                            .clip(RoundedCornerShape(CycleStopRadii.xs))
                            .clickable(enabled = !actionBusy, onClick = onRequestRemove)
                    ) {
                        Text(
                            text = "移除",
                            color = cs.red,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
            }

            if (isSelfHost) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Surface(
                            color = cs.card,
                            shape = RoundedCornerShape(CycleStopRadii.xs),
                            border = BorderStroke(1.dp, cs.border),
                            modifier = Modifier
                                .size(26.dp)
                                .clip(RoundedCornerShape(CycleStopRadii.xs))
                                .clickable(
                                    enabled = canEdit && displayWkg > SQUAD_PACER_MIN_WKG + 0.01,
                                    onClick = onDecrement
                                )
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text("−", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                        Text(
                            text = "${String.format(Locale.US, "%.1f", displayWkg)} W/kg",
                            style = tabularStyle(TextStyle(color = cs.ink, fontSize = 11.5.sp, fontWeight = FontWeight.ExtraBold))
                        )
                        Surface(
                            color = cs.card,
                            shape = RoundedCornerShape(CycleStopRadii.xs),
                            border = BorderStroke(1.dp, cs.border),
                            modifier = Modifier
                                .size(26.dp)
                                .clip(RoundedCornerShape(CycleStopRadii.xs))
                                .clickable(
                                    enabled = canEdit && displayWkg < SQUAD_PACER_MAX_WKG - 0.01,
                                    onClick = onIncrement
                                )
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text("+", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    Text(
                        text = "≈${estimatedWatts}W",
                        style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 10.sp))
                    )
                }
            } else {
                Text(
                    text = "${String.format(Locale.US, "%.1f", displayWkg)} W/kg · ≈ $estimatedWatts W",
                    style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp, fontWeight = FontWeight.Bold))
                )
            }
        }
    }
}

@Composable
private fun StagingEmptySlotCard(
    slot: Int,
    canAddPacer: Boolean,
    actionBusy: Boolean,
    onAddPacer: () -> Unit
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.cardDashed,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, if (canAddPacer) cs.borderStrong else cs.borderDashed),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 78.dp)
            .clip(RoundedCornerShape(CycleStopRadii.md))
            .then(
                if (canAddPacer) {
                    Modifier.clickable(enabled = !actionBusy, onClick = onAddPacer)
                } else {
                    Modifier
                }
            )
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = if (canAddPacer) "＋ 添加配速兔子" else "${slot + 1}号空位",
                color = if (canAddPacer) cs.ink else cs.ink3,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1
            )
            Text(
                text = if (canAddPacer) "${slot + 1}号空位 · 或等好友" else "等待好友加入",
                color = cs.ink3,
                fontSize = 10.sp,
                maxLines = 1
            )
        }
    }
}

@Composable
private fun SlotMiniTag(label: String, bg: Color, ink: Color) {
    Surface(
        color = bg,
        shape = RoundedCornerShape(CycleStopRadii.pill)
    ) {
        Text(
            text = label,
            color = ink,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp)
        )
    }
}

@Composable
private fun StagingSegmentedChoice(
    leftLabel: String,
    rightLabel: String,
    leftSelected: Boolean,
    onSelectLeft: () -> Unit,
    onSelectRight: () -> Unit
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.subtle,
        shape = RoundedCornerShape(CycleStopRadii.sm),
        border = BorderStroke(1.dp, cs.border)
    ) {
        Row(
            modifier = Modifier.padding(2.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Surface(
                color = if (leftSelected) cs.anchor else Color.Transparent,
                shape = RoundedCornerShape(CycleStopRadii.xs),
                modifier = Modifier
                    .heightIn(min = 34.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.xs))
                    .clickable(onClick = onSelectLeft)
            ) {
                Box(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = leftLabel,
                        color = if (leftSelected) cs.anchorInk else cs.ink2,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
            Surface(
                color = if (!leftSelected) cs.anchor else Color.Transparent,
                shape = RoundedCornerShape(CycleStopRadii.xs),
                modifier = Modifier
                    .heightIn(min = 34.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.xs))
                    .clickable(onClick = onSelectRight)
            ) {
                Box(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = rightLabel,
                        color = if (!leftSelected) cs.anchorInk else cs.ink2,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}
