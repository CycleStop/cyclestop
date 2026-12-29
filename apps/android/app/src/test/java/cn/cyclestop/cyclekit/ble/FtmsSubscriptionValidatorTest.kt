package cn.cyclestop.cyclekit.ble

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FtmsSubscriptionValidatorTest {

    @Test
    fun ftmsControlPointRequiresPropertyIndicateAndSelectsIndicationCccd() {
        val result = FtmsSubscriptionValidator.validateForSubscribe(
            characteristicUuid = BleUuidConstants.FTMS_CONTROL_POINT_UUID,
            properties = BleUuidConstants.PROPERTY_WRITE or BleUuidConstants.PROPERTY_INDICATE
        )
        assertTrue(result is SubscriptionValidationResult.Valid)
        val valid = result as SubscriptionValidationResult.Valid
        assertTrue(valid.useIndication)
        assertArrayEquals(BleUuidConstants.ENABLE_INDICATION_VALUE, valid.cccdValue)
    }

    @Test
    fun ftmsControlPointRejectsCharacteristicWithoutPropertyIndicate() {
        val result = FtmsSubscriptionValidator.validateForSubscribe(
            characteristicUuid = BleUuidConstants.FTMS_CONTROL_POINT_UUID,
            properties = BleUuidConstants.PROPERTY_WRITE or BleUuidConstants.PROPERTY_NOTIFY
        )
        assertTrue(result is SubscriptionValidationResult.Invalid)
        val invalid = result as SubscriptionValidationResult.Invalid
        assertEquals("FTMS_MISSING_PROPERTY_INDICATE", invalid.code)
    }

    @Test
    fun indoorBikeDataAndHeartRateUseNotificationValue() {
        val ibd = FtmsSubscriptionValidator.validateForSubscribe(
            characteristicUuid = BleUuidConstants.FTMS_INDOOR_BIKE_DATA_UUID,
            properties = BleUuidConstants.PROPERTY_NOTIFY
        ) as SubscriptionValidationResult.Valid
        assertFalse(ibd.useIndication)
        assertArrayEquals(BleUuidConstants.ENABLE_NOTIFICATION_VALUE, ibd.cccdValue)

        val hr = FtmsSubscriptionValidator.validateForSubscribe(
            characteristicUuid = BleUuidConstants.HEART_RATE_MEASUREMENT_UUID,
            properties = BleUuidConstants.PROPERTY_NOTIFY
        ) as SubscriptionValidationResult.Valid
        assertFalse(hr.useIndication)
        assertArrayEquals(BleUuidConstants.ENABLE_NOTIFICATION_VALUE, hr.cccdValue)
    }

    @Test
    fun nonSubscribableCharacteristicIsRejected() {
        val result = FtmsSubscriptionValidator.validateForSubscribe(
            characteristicUuid = BleUuidConstants.HEART_RATE_MEASUREMENT_UUID,
            properties = BleUuidConstants.PROPERTY_READ
        )
        assertTrue(result is SubscriptionValidationResult.Invalid)
        assertEquals("CHARACTERISTIC_NOT_SUBSCRIBABLE", (result as SubscriptionValidationResult.Invalid).code)
    }
}
