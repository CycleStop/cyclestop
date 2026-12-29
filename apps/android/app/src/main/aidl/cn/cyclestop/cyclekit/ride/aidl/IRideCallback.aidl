package cn.cyclestop.cyclekit.ride.aidl;

interface IRideCallback {
    oneway void onTelemetryDelta(String telemetryDeltaJson);
    oneway void onServiceStateChanged(String serviceStateJson);
    oneway void onScanResult(String scanResultJson);
    oneway void onRuntimeError(String code, String message);
}
