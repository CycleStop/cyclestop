package cn.cyclestop.cyclekit.ble

import java.util.UUID

/**
 * Result of validating a characteristic before enabling CCCD notifications/indications.
 */
sealed class SubscriptionValidationResult {
    data class Valid(
        val useIndication: Boolean,
        val cccdValue: ByteArray
    ) : SubscriptionValidationResult() {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Valid) return false
            return useIndication == other.useIndication && cccdValue.contentEquals(other.cccdValue)
        }

        override fun hashCode(): Int = 31 * useIndication.hashCode() + cccdValue.contentHashCode()
    }

    data class Invalid(
        val code: String,
        val reason: String
    ) : SubscriptionValidationResult()
}

/**
 * Enforces hardware GATT subscription invariants.
 * In particular, FTMS Control Point (0x2AD9) MUST advertise PROPERTY_INDICATE and MUST
 * be subscribed with ENABLE_INDICATION_VALUE.
 */
object FtmsSubscriptionValidator {

    fun validateForSubscribe(
        characteristicUuid: UUID,
        properties: Int,
        requireIndication: Boolean? = null
    ): SubscriptionValidationResult {
        val isFtmsControlPoint =
            BleUuidConstants.normalizeUuid(characteristicUuid.toString()) ==
                BleUuidConstants.normalizeUuid(BleUuidConstants.FTMS_CONTROL_POINT_UUID.toString())

        if (isFtmsControlPoint || requireIndication == true) {
            val hasIndicate = (properties and BleUuidConstants.PROPERTY_INDICATE) != 0
            if (!hasIndicate) {
                return SubscriptionValidationResult.Invalid(
                    code = "FTMS_MISSING_PROPERTY_INDICATE",
                    reason = "Characteristic $characteristicUuid lacks PROPERTY_INDICATE (properties=0x${properties.toString(16)})"
                )
            }
            return SubscriptionValidationResult.Valid(
                useIndication = true,
                cccdValue = BleUuidConstants.ENABLE_INDICATION_VALUE.copyOf()
            )
        }

        val hasNotify = (properties and BleUuidConstants.PROPERTY_NOTIFY) != 0
        if (hasNotify) {
            return SubscriptionValidationResult.Valid(
                useIndication = false,
                cccdValue = BleUuidConstants.ENABLE_NOTIFICATION_VALUE.copyOf()
            )
        }

        val hasIndicate = (properties and BleUuidConstants.PROPERTY_INDICATE) != 0
        if (hasIndicate) {
            return SubscriptionValidationResult.Valid(
                useIndication = true,
                cccdValue = BleUuidConstants.ENABLE_INDICATION_VALUE.copyOf()
            )
        }

        return SubscriptionValidationResult.Invalid(
            code = "CHARACTERISTIC_NOT_SUBSCRIBABLE",
            reason = "Characteristic $characteristicUuid supports neither NOTIFY nor INDICATE (properties=0x${properties.toString(16)})"
        )
    }
}
