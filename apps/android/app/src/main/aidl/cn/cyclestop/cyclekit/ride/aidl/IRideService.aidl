package cn.cyclestop.cyclekit.ride.aidl;

import cn.cyclestop.cyclekit.ride.aidl.IRideCallback;

interface IRideService {
    void registerCallback(IRideCallback callback);
    void unregisterCallback(IRideCallback callback);
    void dispatchCommandJson(String commandJson);
    void startScan(in String[] serviceUuids);
    void stopScan();
    void connectFtmsTrainer(String address);
    void connectHrSensor(String address);
    void setErgTargetWatts(int watts);
    void releaseTrainerControlGraceful();
    void endRideAndRelease();
    String getLatestTelemetryDeltaJson();
    String getServiceStateJson();
    String getTickMetricsJson();
    String getScreenOffLogSummaryJson();
    void recordScreenStateEvent(boolean screenOn, String note);
    void disconnectAll();
    void disconnectDevice(String address);
    String executeDebugHookJson(String requestJson);
    void connectCpsSensor(String address);
    void connectCscSensor(String address);
    void setSimGradePercent(double gradePercent);
    void setManualLevel(int level);
    void setControllableEnabled(boolean enabled);
    void setSafetyMaxErgWatts(int watts);
    String getEngineSnapshotJson();
    String recoverPendingWalJson();
    String startRideSessionJson(String launchConfigJson);
    String finishActiveRideAndReleaseJson(String reason);
    boolean showFloatingBikeComputerJson(String overlayConfigJson);
    void hideFloatingBikeComputer();
}
