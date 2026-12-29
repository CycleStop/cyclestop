import CycleStopCore
import ImageIO
import SwiftUI
import UIKit

/// Explicit pixel-dimension decode tiers so 1344×756 JPEGs and 512×512 WebP medals are
/// downsampled and force-decoded off the main thread via ImageIO instead of saturating RAM.
enum DesignV2ImageSizeBucket: Sendable, Hashable {
    case hero
    case card
    case badge

    var maxPixelSize: Int {
        switch self {
        case .hero: return 1344
        case .card: return 640
        case .badge: return 128
        }
    }

    static func inferred(forSubpath subpath: String) -> DesignV2ImageSizeBucket {
        let lower = subpath.lowercased()
        if lower.contains("badges/") {
            return .badge
        }
        if lower.contains("home-") {
            return .hero
        }
        return .card
    }
}

struct SceneBadgeMedia: Sendable, Equatable, Identifiable {
    let sceneId: String
    let slug: String
    let label: String
    let topInscription: String
    let climbTier: String
    let cardWebpSubpath: String
    let medalWebpSubpath: String

    var id: String { sceneId }
}

/// 1:1 Swift mirror of Desktop `sceneVisualRegistry.ts` & Android `DesignV2Assets.kt`.
enum SceneVisualRegistry {
    static let artMap: [String: String] = [
        "default-loop": "design-v2/art-default-loop.jpg",
        "longjing": "design-v2/art-longjing-dawn.jpg",
        "dalusi": "design-v2/art-dalusi.jpg",
        "qiandaohu": "design-v2/art-qiandaohu.jpg",
        "tianhuangping": "design-v2/art-tianhuangping.jpg",
        "laoshan": "design-v2/art-laoshan.jpg",
        "jietaisi": "design-v2/art-jietaisi.jpg",
        "miaofengshan": "design-v2/art-miaofengshan.jpg",
        "sayram": "design-v2/art-sayram.jpg",
        "sayram-lake": "design-v2/art-sayram.jpg",
        "sayram-loop": "design-v2/art-sayram.jpg",
        "alpe-dhuez": "design-v2/art-alpe-dhuez.jpg",
        "wuzhishan": "design-v2/art-wuzhishan.jpg"
    ]

    static let badgeMap: [String: SceneBadgeMedia] = [
        "longjing": makeBadge("longjing", "01-xihu-longjing", "西湖龙井", "CAT 4 · +245M", "CAT 4"),
        "dalusi": makeBadge("dalusi", "02-dalusi", "大麓寺", "CAT 2 · +586M", "CAT 2"),
        "qiandaohu": makeBadge("qiandaohu", "03-qiandaohu", "千岛湖", "起伏 · +318M", "起伏赛道"),
        "tianhuangping": makeBadge("tianhuangping", "04-tianhuangping", "天荒坪", "CAT 1 · +865M", "CAT 1"),
        "laoshan": makeBadge("laoshan", "05-pishikou", "劈石口", "CAT 3 · +428M", "CAT 3"),
        "jietaisi": makeBadge("jietaisi", "06-jietaisi", "戒台寺", "CAT 3 · +374M", "CAT 3"),
        "miaofengshan": makeBadge("miaofengshan", "07-miaofengshan", "妙峰山", "CAT 1 · +920M", "CAT 1"),
        "sayram": makeBadge("sayram", "08-sailimuhu", "赛里木湖", "起伏 · +410M", "起伏赛道"),
        "alpe-dhuez": makeBadge("alpe-dhuez", "09-alpe-dhuez", "ALPE D'HUEZ", "HC · +1120M", "HC 级"),
        "wuzhishan": makeBadge("wuzhishan", "10-wuzhishan", "五指山", "CAT 2 · +640M", "CAT 2")
    ]

    private static func makeBadge(
        _ sceneId: String,
        _ slug: String,
        _ label: String,
        _ topInscription: String,
        _ climbTier: String
    ) -> SceneBadgeMedia {
        SceneBadgeMedia(
            sceneId: sceneId,
            slug: slug,
            label: label,
            topInscription: topInscription,
            climbTier: climbTier,
            cardWebpSubpath: "design-v2/badges/\(slug)@card.webp",
            medalWebpSubpath: "design-v2/badges/\(slug)@medal.webp"
        )
    }

    static func sceneArtSubpath(for sceneOrWorldId: String?) -> String {
        let resolved = SceneCatalogMetadata.resolveSceneId(sceneOrWorldId)
        return artMap[resolved] ?? artMap["default-loop"]!
    }

    static func badgeMedia(for sceneOrWorldId: String?) -> SceneBadgeMedia {
        let medalId = SceneCatalogMetadata.resolveMedalSceneId(sceneOrWorldId)
        return badgeMap[medalId] ?? badgeMap["longjing"]!
    }
}

/// Bounded thread-safe `NSCache` backed by ImageIO one-step downsampling + immediate background decode
/// (`kCGImageSourceCreateThumbnailFromImageAlways` + `kCGImageSourceShouldCacheImmediately`),
/// eliminating lazy main-thread JPEG/WebP decoding and 32MB cache thrashing on 4GB iPads.
final class DesignV2ImageCache: @unchecked Sendable {
    static let shared = DesignV2ImageCache()

    private let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.totalCostLimit = 32 * 1024 * 1024
        return c
    }()

    private func cacheKey(subpath: String, bucket: DesignV2ImageSizeBucket) -> NSString {
        "\(subpath)#\(bucket.maxPixelSize)" as NSString
    }

    func cachedImage(subpath: String, bucket: DesignV2ImageSizeBucket? = nil) -> UIImage? {
        let resolvedBucket = bucket ?? DesignV2ImageSizeBucket.inferred(forSubpath: subpath)
        return cache.object(forKey: cacheKey(subpath: subpath, bucket: resolvedBucket))
    }

    func loadImageSync(subpath: String, bucket: DesignV2ImageSizeBucket? = nil) -> UIImage? {
        let resolvedBucket = bucket ?? DesignV2ImageSizeBucket.inferred(forSubpath: subpath)
        let key = cacheKey(subpath: subpath, bucket: resolvedBucket)
        if let hit = cache.object(forKey: key) {
            return hit
        }
        guard let url = resolveBundleURL(subpath: subpath) else {
            return nil
        }
        guard let decoded = decodeDownsampledImage(at: url, maxPixelSize: resolvedBucket.maxPixelSize) else {
            return nil
        }
        let cost = decoded.cgImage.map { $0.bytesPerRow * $0.height }
            ?? Int(decoded.size.width * decoded.size.height * decoded.scale * decoded.scale * 4)
        cache.setObject(decoded, forKey: key, cost: max(1, cost))
        return decoded
    }

    /// Downsamples and eagerly decodes any local image URL using ImageIO so CoreAnimation never
    /// blocks the main thread decoding oversized JPEGs/WebPs during 120Hz gestures.
    func decodeDownsampledImage(at url: URL, maxPixelSize: Int) -> UIImage? {
        let sourceOptions: [CFString: Any] = [
            kCGImageSourceShouldCache: false
        ]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, sourceOptions as CFDictionary) else {
            return nil
        }
        let clampedMax = max(32, maxPixelSize)
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: clampedMax
        ]
        if let cgThumb = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) {
            return UIImage(cgImage: cgThumb, scale: 1.0, orientation: .up)
        }
        // Fallback if a codec rejects thumbnail creation
        let fullOptions: [CFString: Any] = [kCGImageSourceShouldCacheImmediately: true]
        if let cgFull = CGImageSourceCreateImageAtIndex(source, 0, fullOptions as CFDictionary) {
            return UIImage(cgImage: cgFull, scale: 1.0, orientation: .up)
        }
        return nil
    }

    private func resolveBundleURL(subpath: String) -> URL? {
        let clean = subpath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let ns = clean as NSString
        let dir = ns.deletingLastPathComponent
        let file = ns.lastPathComponent
        let ext = (file as NSString).pathExtension
        let name = (file as NSString).deletingPathExtension
        if let url = Bundle.main.url(
            forResource: name,
            withExtension: ext.isEmpty ? nil : ext,
            subdirectory: dir.isEmpty ? nil : dir
        ) {
            return url
        }
        return Bundle.main.resourceURL?.appendingPathComponent(clean)
    }
}

/// Fast cached SwiftUI renderer for bundled `design-v2/` hero photos, world artworks, and metallic WebP badges.
struct DesignV2AssetImage: View {
    let subpath: String
    var sizeBucket: DesignV2ImageSizeBucket? = nil
    var contentMode: ContentMode = .fill
    var alignment: Alignment = .center
    var grayscale: Bool = false

    @Environment(\.cycleStopPalette) private var palette
    @State private var loadedImage: UIImage?

    private var effectiveBucket: DesignV2ImageSizeBucket {
        sizeBucket ?? DesignV2ImageSizeBucket.inferred(forSubpath: subpath)
    }

    init(
        subpath: String,
        sizeBucket: DesignV2ImageSizeBucket? = nil,
        contentMode: ContentMode = .fill,
        alignment: Alignment = .center,
        grayscale: Bool = false
    ) {
        self.subpath = subpath
        self.sizeBucket = sizeBucket
        self.contentMode = contentMode
        self.alignment = alignment
        self.grayscale = grayscale
        let resolved = sizeBucket ?? DesignV2ImageSizeBucket.inferred(forSubpath: subpath)
        _loadedImage = State(initialValue: DesignV2ImageCache.shared.cachedImage(subpath: subpath, bucket: resolved))
    }

    var body: some View {
        let bucket = effectiveBucket
        let taskKey = "\(subpath)#\(bucket.maxPixelSize)"
        Color.clear
            .overlay(alignment: alignment) {
                if let image = loadedImage ?? DesignV2ImageCache.shared.cachedImage(subpath: subpath, bucket: bucket) {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                        .saturation(grayscale ? 0.14 : 1.0)
                        .opacity(grayscale ? 0.62 : 1.0)
                } else {
                    LinearGradient(
                        colors: [
                            palette.anchor.opacity(palette.isDark ? 0.92 : 0.86),
                            palette.anchorSurface.opacity(palette.isDark ? 0.85 : 0.72),
                            palette.stage
                        ],
                        startPoint: .topTrailing,
                        endPoint: .bottomLeading
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .allowsHitTesting(false)
            .task(id: taskKey) {
                if let hit = DesignV2ImageCache.shared.cachedImage(subpath: subpath, bucket: bucket) {
                    if loadedImage !== hit { loadedImage = hit }
                    return
                }
                let target = subpath
                let targetBucket = bucket
                let img = await Task.detached(priority: .userInitiated) {
                    DesignV2ImageCache.shared.loadImageSync(subpath: target, bucket: targetBucket)
                }.value
                loadedImage = img
            }
    }
}

/// Renders an Open Asset Pack's own bundled `preview.png` (e.g. `open-packs/packs/scene/*/assets/preview.png`
/// or `rider/*/assets/preview.png`), with a deterministic procedural geometric ridge fallback when absent.
struct OpenPackLocalPreviewImage: View {
    let fileURL: URL?
    let accentColor: Color
    var contentMode: ContentMode = .fill

    @Environment(\.cycleStopPalette) private var palette
    @State private var decodedImage: UIImage?

    init(fileURL: URL?, accentColor: Color, contentMode: ContentMode = .fill) {
        self.fileURL = fileURL
        self.accentColor = accentColor
        self.contentMode = contentMode
        if let fileURL {
            _decodedImage = State(initialValue: DesignV2ImageCache.shared.decodeDownsampledImage(at: fileURL, maxPixelSize: 640))
        }
    }

    var body: some View {
        Color.clear
            .overlay {
                if let img = decodedImage {
                    Image(uiImage: img)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                } else {
                    ZStack {
                        LinearGradient(
                            colors: [
                                accentColor.opacity(0.32),
                                palette.anchor,
                                palette.anchorSurface
                            ],
                            startPoint: .topTrailing,
                            endPoint: .bottomLeading
                        )
                        Canvas { ctx, size in
                            var ridge = Path()
                            ridge.move(to: CGPoint(x: 0, y: size.height))
                            ridge.addLine(to: CGPoint(x: 0, y: size.height * 0.68))
                            ridge.addLine(to: CGPoint(x: size.width * 0.34, y: size.height * 0.48))
                            ridge.addLine(to: CGPoint(x: size.width * 0.68, y: size.height * 0.32))
                            ridge.addLine(to: CGPoint(x: size.width, y: size.height * 0.22))
                            ridge.addLine(to: CGPoint(x: size.width, y: size.height))
                            ridge.closeSubpath()
                            ctx.fill(ridge, with: .color(accentColor.opacity(0.24)))
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .allowsHitTesting(false)
    }
}

/// Crisp vector geometric crest replacing official WebP medal images in `demo` mode
/// (or whenever `design-v2/badges/*.webp` is intentionally excluded from the bundle).
struct OpenPackGeometricBadgeCrest: View {
    let climbLabel: String
    let accentColor: Color
    var earned: Bool = true
    var size: CGFloat = 44

    var body: some View {
        ZStack {
            Circle()
                .fill(accentColor.opacity(earned ? 0.20 : 0.10))
            Circle()
                .stroke(accentColor.opacity(earned ? 0.85 : 0.45), lineWidth: 1.8)
            VStack(spacing: 1) {
                CycleStopIcon(.award, size: size * 0.36, color: accentColor)
                Text(climbLabel)
                    .csFont(.metric(max(8, size * 0.18), weight: .extrabold))
                    .foregroundStyle(accentColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .padding(4)
        }
        .frame(width: size, height: size)
    }
}
