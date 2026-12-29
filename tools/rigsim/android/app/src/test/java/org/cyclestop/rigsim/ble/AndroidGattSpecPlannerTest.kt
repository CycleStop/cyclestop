package org.cyclestop.rigsim.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidGattSpecPlannerTest {

    private fun buildFullSpec(
        controlPointIndicate: Boolean = true,
        advertisingName: String = "Magene-T300Sim",
        includeHrs: Boolean = true,
    ): SpecServerInput {
        val advertised = mutableListOf("1826")
        val services = mutableListOf(
            SpecServiceInput(
                uuid = "00001826-0000-1000-8000-00805f9b34fb",
                shortUuid = "1826",
                primary = true,
                advertise = true,
                characteristics = listOf(
                    SpecCharInput(
                        uuid = "00002acc-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2ACC",
                        properties = PlannedCharProperties(read = true),
                    ),
                    SpecCharInput(
                        uuid = "00002ad2-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2AD2",
                        properties = PlannedCharProperties(notify = true),
                    ),
                    SpecCharInput(
                        uuid = "00002ad8-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2AD8",
                        properties = PlannedCharProperties(read = true),
                    ),
                    SpecCharInput(
                        uuid = "00002ad9-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2AD9",
                        properties = PlannedCharProperties(
                            write = true,
                            notify = !controlPointIndicate,
                            indicate = controlPointIndicate,
                        ),
                    ),
                    SpecCharInput(
                        uuid = "00002ada-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2ADA",
                        properties = PlannedCharProperties(notify = true),
                    ),
                ),
            ),
        )

        if (includeHrs) {
            advertised.add("180D")
            services.add(
                SpecServiceInput(
                    uuid = "0000180d-0000-1000-8000-00805f9b34fb",
                    shortUuid = "180D",
                    primary = true,
                    advertise = true,
                    characteristics = listOf(
                        SpecCharInput(
                            uuid = "00002a37-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A37",
                            properties = PlannedCharProperties(notify = true),
                        ),
                        SpecCharInput(
                            uuid = "00002a38-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A38",
                            properties = PlannedCharProperties(read = true),
                        ),
                    ),
                ),
            )
        }

        // DIS 0x180A
        services.add(
            SpecServiceInput(
                uuid = "0000180a-0000-1000-8000-00805f9b34fb",
                shortUuid = "180A",
                primary = true,
                advertise = false,
                characteristics = listOf(
                    SpecCharInput(
                        uuid = "00002a29-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2A29",
                        properties = PlannedCharProperties(read = true),
                        initialValue = "Magene".toByteArray(),
                    ),
                    SpecCharInput(
                        uuid = "00002a24-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2A24",
                        properties = PlannedCharProperties(read = true),
                        initialValue = "T300-Sim".toByteArray(),
                    ),
                ),
            ),
        )

        // BAS 0x180F
        services.add(
            SpecServiceInput(
                uuid = "0000180f-0000-1000-8000-00805f9b34fb",
                shortUuid = "180F",
                primary = true,
                advertise = false,
                characteristics = listOf(
                    SpecCharInput(
                        uuid = "00002a19-0000-1000-8000-00805f9b34fb",
                        shortUuid = "2A19",
                        properties = PlannedCharProperties(read = true, notify = true),
                        initialValue = byteArrayOf(90),
                    ),
                ),
            ),
        )

        return SpecServerInput(
            advertisingName = advertisingName,
            advertisingNameTruncated = false,
            advertisedServiceUuids = advertised,
            services = services,
        )
    }

    @Test
    fun retainsDisAndBasServicesOnAndroid() {
        val plan = AndroidGattSpecPlanner.plan(buildFullSpec())
        val serviceShorts = plan.services.map { it.shortUuid }

        assertTrue("FTMS 0x1826 must be present", serviceShorts.contains("1826"))
        assertTrue("HRS 0x180D must be present", serviceShorts.contains("180D"))
        assertTrue("DIS 0x180A must be retained on Android", serviceShorts.contains("180A"))
        assertTrue("BAS 0x180F must be retained on Android", serviceShorts.contains("180F"))
        assertTrue(AndroidGattSpecPlanner.isOptionalService("180A"))
        assertTrue(AndroidGattSpecPlanner.isOptionalService("180F"))
        assertFalse(AndroidGattSpecPlanner.isOptionalService("1826"))
    }

    @Test
    fun attachesCccd2902OnlyToNotifyAndIndicateCharacteristics() {
        val plan = AndroidGattSpecPlanner.plan(buildFullSpec(controlPointIndicate = true))
        val charsByShort = plan.services
            .flatMap { it.characteristics }
            .associateBy { it.shortUuid }

        val cccdExpected = listOf("2AD2", "2AD9", "2ADA", "2A37", "2A19")
        for (short in cccdExpected) {
            val ch = charsByShort.getValue(short)
            assertEquals("0x$short should have 1 CCCD descriptor", 1, ch.descriptors.size)
            val cccd = ch.descriptors.single()
            assertEquals(AndroidGattSpecPlanner.CCCD_UUID, cccd.uuid)
            assertEquals(AndroidGattSpecPlanner.CCCD_SHORT, cccd.shortUuid)
            assertEquals(
                AndroidGattSpecPlanner.PERM_READ or AndroidGattSpecPlanner.PERM_WRITE,
                cccd.permissionsMask,
            )
        }

        val readOnlyChars = listOf("2ACC", "2AD8", "2A38", "2A29", "2A24")
        for (short in readOnlyChars) {
            val ch = charsByShort.getValue(short)
            assertTrue("Read-only 0x$short should not have CCCD", ch.descriptors.isEmpty())
            assertEquals(AndroidGattSpecPlanner.PROP_READ, ch.propertiesMask)
            assertEquals(AndroidGattSpecPlanner.PERM_READ, ch.permissionsMask)
        }
    }

    @Test
    fun guard4BadMapsControlPointToNotifyOnlyWithoutIndicate() {
        val standardPlan = AndroidGattSpecPlanner.plan(buildFullSpec(controlPointIndicate = true))
        val standardCp = standardPlan.services
            .first { it.shortUuid == "1826" }
            .characteristics
            .first { it.shortUuid == "2AD9" }
        assertTrue((standardCp.propertiesMask and AndroidGattSpecPlanner.PROP_WRITE) != 0)
        assertTrue((standardCp.propertiesMask and AndroidGattSpecPlanner.PROP_INDICATE) != 0)
        assertEquals(0, standardCp.propertiesMask and AndroidGattSpecPlanner.PROP_NOTIFY)
        assertEquals(1, standardCp.descriptors.size)

        val guard4Plan = AndroidGattSpecPlanner.plan(buildFullSpec(controlPointIndicate = false))
        val guard4Cp = guard4Plan.services
            .first { it.shortUuid == "1826" }
            .characteristics
            .first { it.shortUuid == "2AD9" }
        assertTrue((guard4Cp.propertiesMask and AndroidGattSpecPlanner.PROP_WRITE) != 0)
        assertTrue((guard4Cp.propertiesMask and AndroidGattSpecPlanner.PROP_NOTIFY) != 0)
        assertEquals(0, guard4Cp.propertiesMask and AndroidGattSpecPlanner.PROP_INDICATE)
        assertEquals(1, guard4Cp.descriptors.size)
    }

    @Test
    fun splitsLegacy31ByteAdvertisingIntoPrimaryUuidsAndScanResponseLocalName() {
        val plan = AndroidGattSpecPlanner.plan(
            buildFullSpec(advertisingName = "智能蓝牙功率骑行台模拟器超长名称"),
        )
        val adv = plan.advertising

        assertEquals(listOf("1826", "180D"), adv.primaryServiceShortUuids)
        assertEquals(
            listOf(
                "00001826-0000-1000-8000-00805f9b34fb",
                "0000180d-0000-1000-8000-00805f9b34fb",
            ),
            adv.primaryServiceUuids,
        )
        assertTrue(adv.localNameTruncated)
        assertTrue(
            "UTF-8 local name must stay <= 16 bytes",
            adv.scanResponseLocalName.toByteArray(Charsets.UTF_8).size <= 16,
        )
        assertEquals("智能蓝牙功", adv.scanResponseLocalName)
        // Flags (3B) + 16-bit UUID header (2B) + 2*2B = 9B <= 31B
        assertEquals(9, adv.estimatedPrimaryPayloadBytes)
        assertTrue(adv.estimatedPrimaryPayloadBytes <= AndroidGattSpecPlanner.LEGACY_ADV_MAX_BYTES)
        // Name header (2B) + 15B UTF-8 = 17B <= 31B
        assertEquals(17, adv.estimatedScanResponseBytes)
        assertTrue(adv.estimatedScanResponseBytes <= AndroidGattSpecPlanner.LEGACY_ADV_MAX_BYTES)
    }

    @Test
    fun permissionMatrixCoversApi29ThroughApi35() {
        // API 29-30: legacy location permission
        for (api in 29..30) {
            assertEquals(
                listOf(AndroidGattSpecPlanner.PERMISSION_ACCESS_FINE_LOCATION),
                AndroidGattSpecPlanner.requiredRuntimePermissions(api),
            )
            assertEquals(
                listOf(AndroidGattSpecPlanner.PERMISSION_ACCESS_FINE_LOCATION),
                AndroidGattSpecPlanner.requiredBlePermissions(api),
            )
        }

        // API 31-32: BLUETOOTH_ADVERTISE + BLUETOOTH_CONNECT (no location, no POST_NOTIFICATIONS)
        for (api in 31..32) {
            assertEquals(
                listOf(
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_ADVERTISE,
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_CONNECT,
                ),
                AndroidGattSpecPlanner.requiredRuntimePermissions(api),
            )
            assertEquals(
                listOf(
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_ADVERTISE,
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_CONNECT,
                ),
                AndroidGattSpecPlanner.requiredBlePermissions(api),
            )
        }

        // API 33-35: adds POST_NOTIFICATIONS to runtime permissions while keeping BLE subset lean
        for (api in 33..35) {
            assertEquals(
                listOf(
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_ADVERTISE,
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_CONNECT,
                    AndroidGattSpecPlanner.PERMISSION_POST_NOTIFICATIONS,
                ),
                AndroidGattSpecPlanner.requiredRuntimePermissions(api),
            )
            assertEquals(
                listOf(
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_ADVERTISE,
                    AndroidGattSpecPlanner.PERMISSION_BLUETOOTH_CONNECT,
                ),
                AndroidGattSpecPlanner.requiredBlePermissions(api),
            )
        }
    }

    @Test
    fun plansPowerMeterOnlyWithCpsAndCccd() {
        val spec = SpecServerInput(
            advertisingName = "CS-RigSim-CPS",
            advertisedServiceUuids = listOf("1818"),
            services = listOf(
                SpecServiceInput(
                    uuid = "00001818-0000-1000-8000-00805f9b34fb",
                    shortUuid = "1818",
                    primary = true,
                    advertise = true,
                    characteristics = listOf(
                        SpecCharInput(
                            uuid = "00002a65-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A65",
                            properties = PlannedCharProperties(read = true),
                            initialValue = byteArrayOf(0x08, 0x00, 0x00, 0x00),
                        ),
                        SpecCharInput(
                            uuid = "00002a63-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A63",
                            properties = PlannedCharProperties(notify = true),
                        ),
                    ),
                ),
                SpecServiceInput(
                    uuid = "0000180a-0000-1000-8000-00805f9b34fb",
                    shortUuid = "180A",
                    primary = true,
                    advertise = false,
                    characteristics = listOf(
                        SpecCharInput(
                            uuid = "00002a29-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A29",
                            properties = PlannedCharProperties(read = true),
                        ),
                    ),
                ),
            ),
        )

        val plan = AndroidGattSpecPlanner.plan(spec)
        val cps = plan.services.single { it.shortUuid == AndroidGattSpecPlanner.CPS_SERVICE_SHORT }
        assertEquals("00001818-0000-1000-8000-00805f9b34fb", cps.uuid)
        assertFalse(AndroidGattSpecPlanner.isOptionalService(cps.shortUuid))

        val feat = cps.characteristics.single { it.shortUuid == AndroidGattSpecPlanner.CPS_FEATURE_SHORT }
        assertEquals(AndroidGattSpecPlanner.PROP_READ, feat.propertiesMask)
        assertEquals(AndroidGattSpecPlanner.PERM_READ, feat.permissionsMask)
        assertTrue(feat.descriptors.isEmpty())

        val meas = cps.characteristics.single { it.shortUuid == AndroidGattSpecPlanner.CPS_MEASUREMENT_SHORT }
        assertEquals(AndroidGattSpecPlanner.PROP_NOTIFY, meas.propertiesMask)
        assertEquals(1, meas.descriptors.size)
        val cccd = meas.descriptors.single()
        assertEquals(AndroidGattSpecPlanner.CCCD_UUID, cccd.uuid)
        assertEquals(AndroidGattSpecPlanner.CCCD_SHORT, cccd.shortUuid)
        assertEquals(
            AndroidGattSpecPlanner.PERM_READ or AndroidGattSpecPlanner.PERM_WRITE,
            cccd.permissionsMask,
        )

        assertEquals(listOf("1818"), plan.advertising.primaryServiceShortUuids)
        assertEquals(
            listOf("00001818-0000-1000-8000-00805f9b34fb"),
            plan.advertising.primaryServiceUuids,
        )
        // Flags (3B) + 16-bit UUID header (2B) + 1*2B = 7B <= 31B
        assertEquals(7, plan.advertising.estimatedPrimaryPayloadBytes)
        assertTrue(plan.advertising.estimatedPrimaryPayloadBytes <= AndroidGattSpecPlanner.LEGACY_ADV_MAX_BYTES)
        assertEquals("CS-RigSim-CPS", plan.advertising.scanResponseLocalName)
    }

    @Test
    fun plansCscOnlyWithCsc1816And2A5BCccd() {
        val spec = SpecServerInput(
            advertisingName = "CS-RigSim-CSC",
            advertisedServiceUuids = listOf("1816"),
            services = listOf(
                SpecServiceInput(
                    uuid = "00001816-0000-1000-8000-00805f9b34fb",
                    shortUuid = "1816",
                    primary = true,
                    advertise = true,
                    characteristics = listOf(
                        SpecCharInput(
                            uuid = "00002a5c-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A5C",
                            properties = PlannedCharProperties(read = true),
                            initialValue = byteArrayOf(0x03, 0x00),
                        ),
                        SpecCharInput(
                            uuid = "00002a5b-0000-1000-8000-00805f9b34fb",
                            shortUuid = "2A5B",
                            properties = PlannedCharProperties(notify = true),
                        ),
                    ),
                ),
            ),
        )

        val plan = AndroidGattSpecPlanner.plan(spec)
        val csc = plan.services.single { it.shortUuid == AndroidGattSpecPlanner.CSC_SERVICE_SHORT }
        assertEquals("00001816-0000-1000-8000-00805f9b34fb", csc.uuid)
        assertFalse(AndroidGattSpecPlanner.isOptionalService(csc.shortUuid))

        val feat = csc.characteristics.single { it.shortUuid == AndroidGattSpecPlanner.CSC_FEATURE_SHORT }
        assertEquals(AndroidGattSpecPlanner.PROP_READ, feat.propertiesMask)
        assertEquals(AndroidGattSpecPlanner.PERM_READ, feat.permissionsMask)
        assertTrue(feat.descriptors.isEmpty())

        val meas = csc.characteristics.single { it.shortUuid == AndroidGattSpecPlanner.CSC_MEASUREMENT_SHORT }
        assertEquals(AndroidGattSpecPlanner.PROP_NOTIFY, meas.propertiesMask)
        assertEquals(1, meas.descriptors.size)
        val cccd = meas.descriptors.single()
        assertEquals(AndroidGattSpecPlanner.CCCD_UUID, cccd.uuid)
        assertEquals(AndroidGattSpecPlanner.CCCD_SHORT, cccd.shortUuid)
        assertEquals(
            AndroidGattSpecPlanner.PERM_READ or AndroidGattSpecPlanner.PERM_WRITE,
            cccd.permissionsMask,
        )

        assertEquals(listOf("1816"), plan.advertising.primaryServiceShortUuids)
        assertEquals(
            listOf("00001816-0000-1000-8000-00805f9b34fb"),
            plan.advertising.primaryServiceUuids,
        )
        // Flags (3B) + 16-bit UUID header (2B) + 1*2B = 7B <= 31B
        assertEquals(7, plan.advertising.estimatedPrimaryPayloadBytes)
        assertTrue(plan.advertising.estimatedPrimaryPayloadBytes <= AndroidGattSpecPlanner.LEGACY_ADV_MAX_BYTES)
        assertEquals("CS-RigSim-CSC", plan.advertising.scanResponseLocalName)
    }

    @Test
    fun plansFecTrainerOnlyWith128BitServiceCccdWriteAnd31ByteLegacyFit() {
        val spec = SpecServerInput(
            advertisingName = "CS-RigSim-FEC",
            advertisedServiceUuids = listOf(AndroidGattSpecPlanner.FEC_SERVICE_UUID),
            services = listOf(
                SpecServiceInput(
                    uuid = AndroidGattSpecPlanner.FEC_SERVICE_UUID,
                    shortUuid = AndroidGattSpecPlanner.FEC_SERVICE_SHORT,
                    primary = true,
                    advertise = true,
                    characteristics = listOf(
                        SpecCharInput(
                            uuid = AndroidGattSpecPlanner.FEC_TX_UUID,
                            shortUuid = AndroidGattSpecPlanner.FEC_TX_SHORT,
                            properties = PlannedCharProperties(notify = true),
                        ),
                        SpecCharInput(
                            uuid = AndroidGattSpecPlanner.FEC_RX_UUID,
                            shortUuid = AndroidGattSpecPlanner.FEC_RX_SHORT,
                            properties = PlannedCharProperties(
                                write = true,
                                writeWithoutResponse = true,
                            ),
                        ),
                    ),
                ),
            ),
        )

        val plan = AndroidGattSpecPlanner.plan(spec)
        val fec = plan.services.single { it.shortUuid == AndroidGattSpecPlanner.FEC_SERVICE_SHORT }
        assertEquals(AndroidGattSpecPlanner.FEC_SERVICE_UUID, fec.uuid)
        assertFalse(AndroidGattSpecPlanner.is16BitUuid(fec.uuid))
        assertFalse(AndroidGattSpecPlanner.isOptionalService(fec.shortUuid))
        assertEquals(
            AndroidGattSpecPlanner.FEC_SERVICE_SHORT,
            AndroidGattSpecPlanner.formatUuidForDisplay(fec.shortUuid),
        )

        val tx = fec.characteristics.single { it.shortUuid == AndroidGattSpecPlanner.FEC_TX_SHORT }
        assertEquals(AndroidGattSpecPlanner.FEC_TX_UUID, tx.uuid)
        assertEquals(AndroidGattSpecPlanner.PROP_NOTIFY, tx.propertiesMask)
        assertEquals(1, tx.descriptors.size)
        val txCccd = tx.descriptors.single()
        assertEquals(AndroidGattSpecPlanner.CCCD_UUID, txCccd.uuid)
        assertEquals(AndroidGattSpecPlanner.CCCD_SHORT, txCccd.shortUuid)
        assertEquals(
            AndroidGattSpecPlanner.PERM_READ or AndroidGattSpecPlanner.PERM_WRITE,
            txCccd.permissionsMask,
        )

        val rx = fec.characteristics.single { it.shortUuid == AndroidGattSpecPlanner.FEC_RX_SHORT }
        assertEquals(AndroidGattSpecPlanner.FEC_RX_UUID, rx.uuid)
        assertEquals(
            AndroidGattSpecPlanner.PROP_WRITE or AndroidGattSpecPlanner.PROP_WRITE_NO_RESPONSE,
            rx.propertiesMask,
        )
        assertEquals(AndroidGattSpecPlanner.PERM_WRITE, rx.permissionsMask)
        assertTrue("FE-C RX write characteristic should not attach CCCD", rx.descriptors.isEmpty())

        assertEquals(
            listOf(AndroidGattSpecPlanner.FEC_SERVICE_SHORT),
            plan.advertising.primaryServiceShortUuids,
        )
        assertEquals(
            listOf(AndroidGattSpecPlanner.FEC_SERVICE_UUID),
            plan.advertising.primaryServiceUuids,
        )
        // Flags (3B) + 128-bit UUID header (2B) + 16B UUID = 21B <= 31B
        assertEquals(21, plan.advertising.estimatedPrimaryPayloadBytes)
        assertTrue(plan.advertising.estimatedPrimaryPayloadBytes <= AndroidGattSpecPlanner.LEGACY_ADV_MAX_BYTES)
        // Local Name stays in Scan Response (2B header + 13B ASCII = 15B <= 31B)
        assertEquals("CS-RigSim-FEC", plan.advertising.scanResponseLocalName)
        assertEquals(15, plan.advertising.estimatedScanResponseBytes)
        assertTrue(plan.advertising.estimatedScanResponseBytes <= AndroidGattSpecPlanner.LEGACY_ADV_MAX_BYTES)
    }

    @Test
    fun serviceRegistrationTrackerIgnoresStaleCallbackAcrossGenerations() {
        val tracker = ServiceRegistrationTracker()

        // Generation 1: 1826 added, 180D currently in-flight when a rebuild interrupts it
        val gen1 = tracker.beginRebuild()
        assertEquals(1L, gen1)
        assertEquals(null, tracker.inFlightServiceShortUuid)

        tracker.markInFlight("1826")
        assertEquals("1826", tracker.inFlightServiceShortUuid)
        assertTrue(tracker.consumeServiceAdded("00001826-0000-1000-8000-00805f9b34fb"))
        assertEquals(null, tracker.inFlightServiceShortUuid)

        tracker.markInFlight("180D")
        assertEquals("180D", tracker.inFlightServiceShortUuid)

        // Generation 2 starts before gen 1's 180D callback arrives
        val gen2 = tracker.beginRebuild()
        assertEquals(2L, gen2)
        assertEquals(null, tracker.inFlightServiceShortUuid)

        // Stale gen 1 callback arriving while nothing is in-flight is ignored
        assertFalse(tracker.consumeServiceAdded("0000180d-0000-1000-8000-00805f9b34fb"))

        // Generation 2 starts registering 1818; stale gen 1 180D callback arrives mid-flight
        tracker.markInFlight("1818")
        assertFalse(
            "Stale onServiceAdded from generation N must be ignored during generation N+1",
            tracker.consumeServiceAdded("0000180d-0000-1000-8000-00805f9b34fb"),
        )
        // Active generation N+1 in-flight UUID must remain intact
        assertEquals("1818", tracker.inFlightServiceShortUuid)

        // Genuine generation N+1 callback matches and clears in-flight slot
        assertTrue(tracker.consumeServiceAdded("00001818-0000-1000-8000-00805f9b34fb"))
        assertEquals(null, tracker.inFlightServiceShortUuid)

        // Duplicate callback for already-consumed service is ignored
        assertFalse(tracker.consumeServiceAdded("00001818-0000-1000-8000-00805f9b34fb"))

        // 128-bit FE-C service UUID normalization matches case-insensitively
        tracker.markInFlight(AndroidGattSpecPlanner.FEC_SERVICE_SHORT)
        assertTrue(tracker.consumeServiceAdded(AndroidGattSpecPlanner.FEC_SERVICE_UUID))
        assertEquals(null, tracker.inFlightServiceShortUuid)

        // Clearing on stopBroadcasting rejects any late Binder callback
        tracker.markInFlight("1826")
        tracker.clear()
        assertEquals(null, tracker.inFlightServiceShortUuid)
        assertFalse(tracker.consumeServiceAdded("00001826-0000-1000-8000-00805f9b34fb"))
    }

    @Test
    fun controlLogFilterExcludesPeriodicTelemetryAndRetainsFecTxReplies() {
        // Periodic high-frequency telemetry characteristics are excluded in control-only mode
        assertFalse(AndroidGattSpecPlanner.isControlLogCharacteristic("2AD2"))
        assertFalse(AndroidGattSpecPlanner.isControlLogCharacteristic("00002ad2-0000-1000-8000-00805f9b34fb"))
        assertFalse(AndroidGattSpecPlanner.isControlLogCharacteristic("2A37"))
        assertFalse(AndroidGattSpecPlanner.isControlLogCharacteristic("2A63"))
        assertFalse(AndroidGattSpecPlanner.isControlLogCharacteristic("2A5B"))

        // Control characteristics and FE-C TX replies (Page 0x47 / 0x36) remain visible
        assertTrue(AndroidGattSpecPlanner.isControlLogCharacteristic("2AD9"))
        assertTrue(AndroidGattSpecPlanner.isControlLogCharacteristic("2ADA"))
        assertTrue(AndroidGattSpecPlanner.isControlLogCharacteristic(AndroidGattSpecPlanner.FEC_RX_SHORT))
        assertTrue(AndroidGattSpecPlanner.isControlLogCharacteristic(AndroidGattSpecPlanner.FEC_TX_SHORT))
        assertTrue(AndroidGattSpecPlanner.isControlLogCharacteristic(AndroidGattSpecPlanner.FEC_TX_UUID))
        assertTrue(AndroidGattSpecPlanner.isControlLogCharacteristic("FAULT"))
    }
}
