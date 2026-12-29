package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.squad.MAX_ROOM_MEMBERS
import cn.cyclestop.cyclekit.squad.SQUAD_START_COUNTDOWN_SECONDS
import cn.cyclestop.cyclekit.squad.SquadConnectionState
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.squad.SquadRideKind
import cn.cyclestop.cyclekit.squad.SquadRoomPhase
import cn.cyclestop.cyclekit.squad.SquadViewSnapshot
import cn.cyclestop.cyclekit.squad.computeCountdownRemainingMs
import cn.cyclestop.cyclekit.squad.formatFinishTime
import cn.cyclestop.cyclekit.squad.formatRelativeGap
import cn.cyclestop.cyclekit.squad.formatSquadRoomCode
import cn.cyclestop.cyclekit.squad.resolveCountdownDisplayStep
import cn.cyclestop.cyclekit.squad.sortSquadCardRiders
import cn.cyclestop.cyclekit.ui.parseHexColorOrDefault
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

/**
 * Full-screen semi-transparent 8-second synchronized start countdown overlay (1:1 parity of
 * desktop `SquadStartCountdownOverlay.tsx`).
 *
 * Uses discrete integer-second delays (no 60Hz animation/recomposition) and automatically hides
 * after reaching `GO!`.
 */
@Composable
fun SquadStartCountdownOverlay(
    view: SquadViewSnapshot,
    onGo: () -> Unit = {},
    onCancel: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val isWaitingHostReady = view.isInRoom &&
        view.roomPhase == SquadRoomPhase.LAUNCHING &&
        view.goAtServerMs == null
    val goAtServerMs = view.goAtServerMs
    val isCountdownPhase = view.isInRoom && goAtServerMs != null

    if (!isWaitingHostReady && !isCountdownPhase) return

    var displayStep by remember(view.roomCode, goAtServerMs) {
        val initial = if (goAtServerMs != null) {
            val rem = computeCountdownRemainingMs(goAtServerMs, view.clockOffsetMs)
            resolveCountdownDisplayStep(rem)
        } else {
            SQUAD_START_COUNTDOWN_SECONDS
        }
        mutableIntStateOf(initial)
    }
    var visible by remember(view.roomCode, goAtServerMs) {
        val initialVisible = if (goAtServerMs != null) {
            computeCountdownRemainingMs(goAtServerMs, view.clockOffsetMs) > -700L
        } else {
            true
        }
        mutableStateOf(initialVisible)
    }
    var firedGo by remember(view.roomCode, goAtServerMs) { mutableStateOf(false) }

    val currentOffsetMs by rememberUpdatedState(view.clockOffsetMs)
    val currentOnGo by rememberUpdatedState(onGo)

    LaunchedEffect(view.roomCode, goAtServerMs) {
        val targetMs = goAtServerMs ?: return@LaunchedEffect
        while (true) {
            val rem = computeCountdownRemainingMs(targetMs, currentOffsetMs)
            if (rem <= 0L) {
                displayStep = 0
                if (!firedGo) {
                    firedGo = true
                    currentOnGo()
                }
                delay(650L)
                visible = false
                break
            }
            displayStep = resolveCountdownDisplayStep(rem)
            val mod = rem % 1000L
            val stepDelay = (if (mod == 0L) 1000L else mod).coerceIn(16L, 1000L)
            delay(stepDelay)
        }
    }

    if (!visible) return

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xB80A0E14))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = {}
            ),
        contentAlignment = Alignment.Center
    ) {
        Surface(
            color = CycleStopCockpitColors.glassStrong,
            shape = RoundedCornerShape(CycleStopRadii.xl),
            border = BorderStroke(1.dp, CycleStopCockpitColors.border),
            modifier = Modifier
                .widthIn(min = 320.dp, max = 440.dp)
                .padding(horizontal = 24.dp)
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 28.dp, vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (isWaitingHostReady) {
                    Text(
                        text = "起跑线集结 · s = 0 m",
                        color = CycleStopCockpitColors.cyan,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = "已进入起跑线 · 等待房主加载完成…",
                        color = CycleStopCockpitColors.ink,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.ExtraBold,
                        textAlign = TextAlign.Center
                    )
                    Text(
                        text = "可提前轻踩热腿，发车倒数归零后解锁位移并开始计时",
                        color = CycleStopCockpitColors.muted,
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center
                    )
                } else {
                    Text(
                        text = "齐发同步倒数",
                        color = CycleStopCockpitColors.cyan,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = if (displayStep <= 0) "GO!" else "$displayStep",
                        style = tabularStyle(
                            TextStyle(
                                color = if (displayStep <= 0) {
                                    CycleStopCockpitColors.green
                                } else {
                                    CycleStopCockpitColors.ink
                                },
                                fontSize = 72.sp,
                                fontWeight = FontWeight.Black,
                                lineHeight = 76.sp
                            )
                        )
                    )
                    Text(
                        text = "${SQUAD_START_COUNTDOWN_SECONDS} 秒同步发车，可提前轻踩热腿",
                        color = CycleStopCockpitColors.muted,
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center
                    )
                }

                Spacer(modifier = Modifier.height(4.dp))
                OutlinedButton(
                    onClick = onCancel,
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = CycleStopCockpitColors.ink),
                    border = BorderStroke(1.dp, CycleStopCockpitColors.border),
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    contentPadding = PaddingValues(horizontal = 18.dp, vertical = 8.dp),
                    modifier = Modifier.heightIn(min = 44.dp)
                ) {
                    Text("退出起跑线", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

/**
 * Right-side floating Always-Dark translucent glass Squad ranking & relative gap card
 * (1:1 Desktop parity of `SquadCard.tsx`), with 2-step leave-room confirmation.
 */
@Composable
fun SquadCard(
    view: SquadViewSnapshot,
    allRiders: List<SquadPeer3d>,
    localSegmentId: String? = null,
    selfSMeters: Double? = null,
    selfSpeedMps: Double? = null,
    loopLengthMeters: Double? = null,
    onLeaveSquad: () -> Unit = {},
    collapsed: Boolean? = null,
    onCollapsedChange: ((Boolean) -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val inRoom = view.roomCode != null && view.isInRoom
    val hasPacers = allRiders.any { it.isLocalPacer }
    if (!inRoom && !hasPacers) return

    val clipboard = LocalClipboardManager.current
    val coroutineScope = rememberCoroutineScope()
    var internalCollapsed by remember { mutableStateOf(false) }
    val isCollapsed = collapsed ?: internalCollapsed
    fun toggleCollapsed() {
        val next = !isCollapsed
        if (onCollapsedChange != null) onCollapsedChange(next) else internalCollapsed = next
    }
    var copied by remember { mutableStateOf(false) }
    var confirmLeave by remember { mutableStateOf(false) }

    val selfPeer = allRiders.firstOrNull { it.isSelf }
    val effectiveSelfS = selfSMeters ?: selfPeer?.sMeters ?: 0.0
    val effectiveSelfSpeed = selfSpeedMps ?: selfPeer?.speedMps ?: 0.0
    val sortedRiders = remember(allRiders, effectiveSelfS, loopLengthMeters) {
        sortSquadCardRiders(allRiders, effectiveSelfS, loopLengthMeters)
    }

    val realMemberCount = if (inRoom) view.members.size else 0
    val maxMembers = view.maxMembers.coerceAtLeast(1).coerceAtMost(MAX_ROOM_MEMBERS)
    val reconnecting = inRoom && (
        view.connectionState == SquadConnectionState.RECONNECTING ||
            view.connectionState == SquadConnectionState.CONNECTING
        )
    val connDotColor = when {
        !inRoom -> CycleStopCockpitColors.green
        view.connectionState == SquadConnectionState.CONNECTED -> CycleStopCockpitColors.green
        reconnecting -> CycleStopCockpitColors.gold
        else -> CycleStopCockpitColors.red
    }

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = modifier.widthIn(min = 216.dp, max = 252.dp)
    ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
            // Header row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .background(connDotColor, CircleShape)
                )
                if (inRoom && view.roomCode != null) {
                    Text(
                        text = if (reconnecting) "重连小队中…" else formatSquadRoomCode(view.roomCode),
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.ExtraBold
                            )
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Surface(
                        color = if (copied) CycleStopCockpitColors.greenSoft else Color.White.copy(alpha = 0.08f),
                        shape = RoundedCornerShape(CycleStopRadii.xs),
                        modifier = Modifier
                            .clip(RoundedCornerShape(CycleStopRadii.xs))
                            .clickable {
                                clipboard.setText(AnnotatedString(view.roomCode))
                                copied = true
                                coroutineScope.launch {
                                    delay(1500L)
                                    copied = false
                                }
                            }
                    ) {
                        Text(
                            text = if (copied) "已复制" else "复制",
                            color = if (copied) CycleStopCockpitColors.green else CycleStopCockpitColors.ink,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp)
                        )
                    }
                    Text(
                        text = "$realMemberCount/$maxMembers",
                        style = tabularStyle(
                            TextStyle(
                                color = CycleStopCockpitColors.muted,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold
                            )
                        )
                    )
                } else {
                    Text(
                        text = "本地配速",
                        color = CycleStopCockpitColors.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.weight(1f)
                    )
                }

                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.xs))
                        .background(Color.White.copy(alpha = 0.06f))
                        .clickable { toggleCollapsed() },
                    contentAlignment = Alignment.Center
                ) {
                    WorkbenchIcon(
                        imageVector = if (isCollapsed) WorkbenchIcons.ChevronRight else WorkbenchIcons.ChevronDown,
                        contentDescription = if (isCollapsed) "展开小队" else "收起小队",
                        tint = CycleStopCockpitColors.ink,
                        size = 13.dp
                    )
                }
            }

            if (!isCollapsed) {
                Spacer(modifier = Modifier.height(6.dp))
                HorizontalDivider(color = CycleStopCockpitColors.border)
                Spacer(modifier = Modifier.height(4.dp))

                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    sortedRiders.forEach { rider ->
                        SquadCardRow(
                            rider = rider,
                            localSegmentId = localSegmentId,
                            effectiveSelfS = effectiveSelfS,
                            effectiveSelfSpeed = effectiveSelfSpeed,
                            loopLengthMeters = loopLengthMeters
                        )
                    }
                }

                if (inRoom) {
                    Spacer(modifier = Modifier.height(6.dp))
                    HorizontalDivider(color = CycleStopCockpitColors.border)
                    Spacer(modifier = Modifier.height(5.dp))
                    if (confirmLeave) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Surface(
                                color = Color.White.copy(alpha = 0.08f),
                                shape = RoundedCornerShape(CycleStopRadii.xs),
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(CycleStopRadii.xs))
                                    .clickable { confirmLeave = false }
                            ) {
                                Box(
                                    modifier = Modifier.padding(vertical = 6.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text("取消", color = CycleStopCockpitColors.ink, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            Surface(
                                color = CycleStopCockpitColors.dangerSoft,
                                shape = RoundedCornerShape(CycleStopRadii.xs),
                                border = BorderStroke(1.dp, CycleStopCockpitColors.red.copy(alpha = 0.6f)),
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(CycleStopRadii.xs))
                                    .clickable {
                                        confirmLeave = false
                                        onLeaveSquad()
                                    }
                            ) {
                                Box(
                                    modifier = Modifier.padding(vertical = 6.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text("确认离房", color = CycleStopCockpitColors.red, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(CycleStopRadii.xs))
                                .clickable { confirmLeave = true }
                                .padding(vertical = 4.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = "离开小队房间",
                                color = CycleStopCockpitColors.muted,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SquadCardRow(
    rider: SquadPeer3d,
    localSegmentId: String?,
    effectiveSelfS: Double,
    effectiveSelfSpeed: Double,
    loopLengthMeters: Double?
) {
    val isReversedSegment = !rider.isSelf &&
        !rider.isLocalPacer &&
        !localSegmentId.isNullOrBlank() &&
        rider.activeSegmentId.isNotBlank() &&
        rider.activeSegmentId != localSegmentId
    val isSimFinisher = rider.rideKind == SquadRideKind.SEGMENT_SIM &&
        !rider.isLocalPacer &&
        rider.completed &&
        rider.finalSegmentSec != null
    val isPacerFinisher = rider.isLocalPacer && rider.completed && rider.finalSegmentSec != null

    val isFinisher = isSimFinisher || isPacerFinisher
    val trailingText = when {
        isFinisher -> formatFinishTime(rider.finalSegmentSec ?: 0.0)
        rider.stale -> "离线"
        isReversedSegment -> "已掉头"
        rider.isSelf -> "我"
        else -> formatRelativeGap(rider, effectiveSelfS, effectiveSelfSpeed, loopLengthMeters)
    }

    val riderColor = parseHexColorOrDefault(rider.color, CycleStopCockpitColors.cyan)
    val rowBg = if (rider.isSelf) Color(0x24FFE39A) else Color.Transparent
    val rowBorder = if (rider.isSelf) Color(0x8CFFE39A) else Color.Transparent
    val alpha = if (rider.stale) 0.55f else 1f
    val displayWkg = if (rider.isLocalPacer) rider.targetWkg ?: rider.wkg else rider.wkg

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(CycleStopRadii.xs))
            .background(rowBg)
            .border(1.dp, rowBorder, RoundedCornerShape(CycleStopRadii.xs))
            .padding(horizontal = 5.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (rider.isLocalPacer) {
                WorkbenchIcon(
                    imageVector = WorkbenchIcons.Zap,
                    contentDescription = null,
                    tint = riderColor.copy(alpha = alpha),
                    size = 12.dp
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .background(riderColor.copy(alpha = alpha), CircleShape)
                )
            }
            Text(
                text = rider.displayName,
                color = CycleStopCockpitColors.ink.copy(alpha = alpha),
                fontSize = 11.sp,
                fontWeight = if (rider.isSelf) FontWeight.ExtraBold else FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (rider.isLocalPacer) {
                SquadMiniBadge("配速", CycleStopCockpitColors.cyan)
            } else if (rider.rideKind == SquadRideKind.WORKOUT) {
                SquadMiniBadge("课程", CycleStopCockpitColors.gold)
            }
        }

        Spacer(modifier = Modifier.width(6.dp))

        Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "${String.format(Locale.US, "%.1f", displayWkg)} W/kg",
                style = tabularStyle(
                    TextStyle(
                        color = CycleStopCockpitColors.muted.copy(alpha = alpha),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                )
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (isFinisher) {
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.Check,
                        contentDescription = null,
                        tint = CycleStopCockpitColors.green,
                        size = 11.dp
                    )
                } else if (isReversedSegment) {
                    WorkbenchIcon(
                        imageVector = WorkbenchIcons.Refresh,
                        contentDescription = null,
                        tint = CycleStopCockpitColors.ink.copy(alpha = alpha),
                        size = 10.dp
                    )
                }
                Text(
                    text = trailingText,
                    style = tabularStyle(
                        TextStyle(
                            color = when {
                                isFinisher -> CycleStopCockpitColors.green
                                rider.isSelf -> CycleStopCockpitColors.gold
                                trailingText.startsWith("+") -> CycleStopCockpitColors.gold
                                else -> CycleStopCockpitColors.ink.copy(alpha = alpha)
                            },
                            fontSize = 10.sp,
                            fontWeight = FontWeight.ExtraBold
                        )
                    )
                )
            }
        }
    }
}

@Composable
private fun SquadMiniBadge(text: String, accent: Color) {
    Surface(
        color = accent.copy(alpha = 0.16f),
        shape = RoundedCornerShape(4.dp)
    ) {
        Text(
            text = text,
            color = accent,
            fontSize = 9.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp)
        )
    }
}
