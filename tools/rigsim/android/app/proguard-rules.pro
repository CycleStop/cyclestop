# CycleStop RigSim Android R8 / ProGuard Rules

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

# --- UniFFI generated Kotlin bindings (uniffi.rigsim_core) ---
-keep class uniffi.** { *; }
-keep interface uniffi.** { *; }
