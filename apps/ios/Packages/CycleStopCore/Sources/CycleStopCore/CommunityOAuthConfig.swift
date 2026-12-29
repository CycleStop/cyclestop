import Foundation

public enum CycleKitAuthConstants {
    #if COMMUNITY_DEV
    public static let defaultPlatformOrigin = "https://dev.cyclestop.cloud"
    public static let defaultApiOrigin = "https://api-dev.cyclestop.cloud"
    #else
    public static let defaultPlatformOrigin = "https://cyclestop.cloud"
    public static let defaultApiOrigin = "https://api.cyclestop.cloud"
    #endif
    public static let defaultOAuthResource = defaultApiOrigin + "/community"
    public static let issuer = defaultApiOrigin + "/oauth"
    public static let uploadSource = "community"

    public static let iosStaticClientId = "cyclestop-community-ios"

    public static let primaryRedirectUri = fallbackRedirectUri

    public static let fallbackRedirectUri = "cn.cyclestop.cyclekit://oauth/callback"

    public static let callbackURLScheme = "cn.cyclestop.cyclekit"

    public static let intervalsCallbackPath = "/me/data-sources/intervals/callback"

    public static let defaultEmbeddedPlatformUrl = ""

    public static let bridgeVersion = 2

    public static let javaScriptSymbolPrefix: String = "__cyclekit"
    public static let webMessageBridgeName = "cyclekitAuthBridge"

    public static let defaultRefreshSkewSeconds: TimeInterval = 120

    public static let defaultAccessTokenTtlSeconds: TimeInterval = 24 * 60 * 60

    public static let defaultOAuthScopes: [String] = [
        "read:profile",
        "read:training_load",
        "read:activities",
        "read:workouts"
    ]
    public static let community = true
    public static let disclosure = "Community Build · Powered by CycleStop Open Core（非官方签名发行版）"
    public static let storage = StorageNames(namespace: callbackURLScheme, dataDirectory: "cyclekit-data")
}
