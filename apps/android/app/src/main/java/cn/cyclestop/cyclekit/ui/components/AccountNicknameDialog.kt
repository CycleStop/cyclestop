package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.auth.AccountNicknameValidator
import cn.cyclestop.cyclekit.auth.TokenRedactor
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private const val UTF8_BYTE_WARNING_THRESHOLD = 72

/**
 * Desktop Design v2 style account nickname editor dialog mirroring
 * `apps/desktop/src/renderer/src/components/workbench/AccountNicknameModal.tsx`.
 *
 * Supports Light/Dark themes, live 2–24 character validation, saving state,
 * and inline error feedback.
 */
@Composable
fun AccountNicknameDialog(
    currentNickname: String?,
    isAuthenticated: Boolean = true,
    onSave: suspend (String) -> Result<*>,
    onDismiss: () -> Unit,
    onSaved: ((String) -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    val coroutineScope = rememberCoroutineScope()

    var rawValue by remember { mutableStateOf(currentNickname.orEmpty()) }
    var touched by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var serverError by remember { mutableStateOf<String?>(null) }
    var unchangedHint by remember { mutableStateOf(false) }

    val validation = remember(rawValue) { AccountNicknameValidator.validate(rawValue) }
    val normalizedCurrent = remember(currentNickname) {
        currentNickname?.let(AccountNicknameValidator::normalize).orEmpty()
    }
    val isUnchanged = normalizedCurrent.isNotEmpty() &&
        validation.isValid &&
        validation.normalized == normalizedCurrent

    val localError = if (touched && !validation.isValid) validation.errorMessage else null
    val displayError = serverError ?: localError
    val countOverLimit = validation.codePoints > AccountNicknameValidator.MAX_CODE_POINTS ||
        validation.utf8Bytes > AccountNicknameValidator.MAX_UTF8_BYTES
    val showByteCount = validation.utf8Bytes >= UTF8_BYTE_WARNING_THRESHOLD ||
        validation.utf8Bytes > AccountNicknameValidator.MAX_UTF8_BYTES

    fun submitNickname() {
        if (saving) return
        touched = true
        serverError = null
        if (!isAuthenticated) return
        if (!validation.isValid) {
            unchangedHint = false
            return
        }
        if (isUnchanged) {
            unchangedHint = true
            return
        }
        unchangedHint = false
        saving = true
        val normalized = validation.normalized
        coroutineScope.launch {
            val result: Result<Any?> = try {
                onSave(normalized)
            } catch (e: CancellationException) {
                throw e
            } catch (err: Throwable) {
                Result.failure(err)
            }
            saving = false
            result.fold(
                onSuccess = {
                    onSaved?.invoke(normalized)
                    onDismiss()
                },
                onFailure = { err ->
                    serverError = TokenRedactor.redactLogText(
                        err.message?.takeIf { it.isNotBlank() } ?: "暂时无法连接云端服务，请检查网络后重试",
                    )
                },
            )
        }
    }

    val submitEnabled = !saving && isAuthenticated && (!touched || validation.isValid)

    Dialog(
        onDismissRequest = { if (!saving) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            color = cs.card,
            shape = RoundedCornerShape(CycleStopRadii.xl),
            border = BorderStroke(1.dp, cs.borderStrong),
            shadowElevation = 14.dp,
            modifier = Modifier
                .padding(horizontal = 24.dp, vertical = 16.dp)
                .widthIn(max = 480.dp)
                .fillMaxWidth(),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                // Header
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(RoundedCornerShape(CycleStopRadii.sm))
                                .background(cs.subtle)
                                .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.sm)),
                            contentAlignment = Alignment.Center,
                        ) {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.Edit,
                                tint = cs.ink,
                                size = 16.dp,
                            )
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "修改昵称",
                                color = cs.ink,
                                fontSize = 17.sp,
                                fontWeight = FontWeight.ExtraBold,
                            )
                            Text(
                                text = "同步展示于 CycleStop 移动端、桌面端与主站资料",
                                color = cs.ink2,
                                fontSize = 12.sp,
                            )
                        }
                    }

                    Spacer(modifier = Modifier.width(8.dp))

                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .background(cs.card)
                            .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.sm))
                            .clickable(enabled = !saving, onClick = onDismiss),
                        contentAlignment = Alignment.Center,
                    ) {
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.X,
                            contentDescription = "关闭修改昵称",
                            tint = cs.ink2,
                            size = 15.dp,
                        )
                    }
                }

                HorizontalDivider(color = cs.divider)

                // Body
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (!isAuthenticated) {
                        Surface(
                            color = cs.warnSoft,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, cs.warnDot.copy(alpha = 0.35f)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = "当前未登录 CycleStop 账号，请先登录后再修改昵称。",
                                color = cs.warn,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "新昵称",
                            color = cs.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "${validation.codePoints} / ${AccountNicknameValidator.MAX_CODE_POINTS}",
                            style = CycleStopTypography.metricSmall,
                            color = if (countOverLimit) cs.red else cs.ink3,
                        )
                    }

                    OutlinedTextField(
                        value = rawValue,
                        onValueChange = { next ->
                            rawValue = next
                            touched = true
                            serverError = null
                            unchangedHint = false
                        },
                        enabled = !saving && isAuthenticated,
                        singleLine = true,
                        isError = displayError != null,
                        placeholder = {
                            Text(
                                text = "输入 2–24 个字符的骑手昵称",
                                color = cs.ink4,
                                fontSize = 14.sp,
                            )
                        },
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = cs.inputBg,
                            unfocusedContainerColor = cs.inputBg,
                            disabledContainerColor = cs.subtle,
                            focusedTextColor = cs.ink,
                            unfocusedTextColor = cs.ink,
                            disabledTextColor = cs.ink3,
                            focusedBorderColor = cs.ink,
                            unfocusedBorderColor = cs.borderStrong,
                            errorBorderColor = cs.red,
                            cursorColor = cs.red,
                        ),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { submitNickname() }),
                        modifier = Modifier.fillMaxWidth(),
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "支持中英文、数字与常用符号，首尾空白与连续空格将自动整理",
                            color = cs.ink3,
                            fontSize = 11.5.sp,
                            modifier = Modifier.weight(1f),
                        )
                        if (showByteCount) {
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "UTF-8 ${validation.utf8Bytes}/${AccountNicknameValidator.MAX_UTF8_BYTES}",
                                style = CycleStopTypography.metricSmall,
                                fontSize = 11.sp,
                                color = if (validation.utf8Bytes > AccountNicknameValidator.MAX_UTF8_BYTES) {
                                    cs.red
                                } else {
                                    cs.ink3
                                },
                            )
                        }
                    }

                    if (displayError != null) {
                        Text(
                            text = displayError,
                            color = cs.red,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    } else if (unchangedHint || (touched && isUnchanged)) {
                        Text(
                            text = "昵称未发生变化",
                            color = cs.ink3,
                            fontSize = 12.5.sp,
                        )
                    }
                }

                HorizontalDivider(color = cs.divider)

                // Footer
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        onClick = onDismiss,
                        enabled = !saving,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        border = BorderStroke(1.dp, cs.borderStrong),
                        modifier = Modifier.heightIn(min = 42.dp),
                    ) {
                        Text(
                            text = "取消",
                            color = cs.ink,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    Spacer(modifier = Modifier.width(10.dp))

                    Button(
                        onClick = { submitNickname() },
                        enabled = submitEnabled,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = cs.red,
                            contentColor = cs.redInk,
                            disabledContainerColor = cs.red.copy(alpha = 0.4f),
                            disabledContentColor = cs.redInk.copy(alpha = 0.7f),
                        ),
                        modifier = Modifier.heightIn(min = 42.dp),
                    ) {
                        if (saving) {
                            CircularProgressIndicator(
                                color = cs.redInk,
                                strokeWidth = 2.dp,
                                modifier = Modifier.size(14.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = "保存中…",
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        } else {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.Check,
                                tint = cs.redInk,
                                size = 14.dp,
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = "保存昵称",
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                }
            }
        }
    }
}
