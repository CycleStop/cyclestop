# CycleStop Android R8 / ProGuard Rules

# --- JNA (required by UniFFI Kotlin bindings) ---
-dontwarn java.awt.**
-dontwarn java.beans.**
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.Library { *; }
-keep class * implements com.sun.jna.Callback { *; }
-keep class * extends com.sun.jna.Structure {
    public *;
    protected *;
}
-keepclassmembers class * extends com.sun.jna.Structure {
    public <fields>;
    public <init>(...);
}
-keepclassmembers class com.sun.jna.Native {
    public static <methods>;
    private static <methods>;
}

# --- UniFFI generated Kotlin bindings (cn.cyclestop.cyclekit.mobile.uniffi) ---
-keep class cn.cyclestop.cyclekit.mobile.uniffi.** { *; }
-keep interface cn.cyclestop.cyclekit.mobile.uniffi.** { *; }
-keep class uniffi.** { *; }
-keep interface uniffi.** { *; }

# --- AIDL IPC contracts between UI process and :ride process ---
-keep class cn.cyclestop.cyclekit.ride.aidl.** { *; }
-keep interface cn.cyclestop.cyclekit.ride.aidl.** { *; }
