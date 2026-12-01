#if os(iOS)
import AVFoundation
import ImageIO
import SwiftUI
import UIKit

/// The plain-text What's New / changelog sheet, driven by the bundled `CHANGELOG.md`.
/// `.whatsNew` lists the versions released since the reader last looked; `.full` lists every version.
struct ChangelogSheet: View {
    enum Mode: Equatable { case whatsNew, full }

    let whatsNewReleases: [ChangelogRelease]
    let allReleases: [ChangelogRelease]
    let onContinue: () -> Void

    @State private var mode: Mode
    @State private var closedVersions: Set<String>
    /// Per-item media choices; cleared whenever the reader flips the Media switch.
    @State private var mediaOverrides: [String: Bool] = [:]
    /// The reader's Media switch. Unset until they flip it; once set it overrides each item's author default.
    @AppStorage(ChangelogSheet.mediaPreferenceKey) private var mediaPreference: Bool?

    @Environment(\.colorScheme) private var colorScheme

    static let mediaPreferenceKey = "changelog.showsMedia"
    private static let appName = "Health.md"

    init(
        mode: Mode,
        whatsNewReleases: [ChangelogRelease],
        allReleases: [ChangelogRelease],
        onContinue: @escaping () -> Void
    ) {
        self.whatsNewReleases = whatsNewReleases
        self.allReleases = allReleases
        self.onContinue = onContinue
        _mode = State(initialValue: mode)
        _closedVersions = State(initialValue: mode == .full ? Self.closedByDefault(allReleases) : [])
    }

    /// The full history opens with only the newest version expanded.
    private static func closedByDefault(_ releases: [ChangelogRelease]) -> Set<String> {
        Set(releases.dropFirst().map(\.version))
    }

    private var releases: [ChangelogRelease] { mode == .whatsNew ? whatsNewReleases : allReleases }
    private var colors: ChangelogColors { ChangelogColors(colorScheme: colorScheme) }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 4) {
                    ForEach(releases) { release in
                        versionSection(release)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .accessibilityIdentifier("whatsNew.list")
            footer
        }
        .background(colors.background.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .tint(colors.link)
        .preferredColorScheme(Self.forcedColorScheme)
    }

    private static var forcedColorScheme: ColorScheme? {
        switch TestMode.changelogColorScheme {
        case "dark": return .dark
        case "light": return .light
        default: return nil
        }
    }

    // MARK: Header

    private var header: some View {
        HStack(alignment: .bottom, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(mode == .whatsNew ? String(localized: "\(Self.appName) updated") : Self.appName)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(colors.muted)
                    .accessibilityIdentifier("whatsNew.subtitle")
                Text(mode == .whatsNew ? String(localized: "What’s new") : String(localized: "Changelog"))
                    .font(.system(.title, design: .monospaced, weight: .bold))
                    .foregroundStyle(colors.text)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("whatsNew.title")
            }
            Spacer(minLength: 0)
            if hasMedia {
                Toggle(isOn: mediaSwitch) {
                    Text("Media")
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(colors.muted)
                }
                .fixedSize()
                .tint(colors.link)
                .accessibilityIdentifier("whatsNew.mediaSwitch")
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 28)
        .padding(.bottom, 16)
        .overlay(alignment: .bottom) { colors.rule.frame(height: 1) }
    }

    private var hasMedia: Bool { releases.contains(where: \.hasMedia) }

    /// Shows the stored choice; before the reader has chosen, it reads on when any media opens by default.
    private var mediaSwitch: Binding<Bool> {
        Binding(
            get: {
                mediaPreference ?? releases.contains { release in
                    release.sections.contains { $0.entries.contains { $0.media.map { !$0.collapsed } ?? false } }
                }
            },
            set: { newValue in
                mediaPreference = newValue
                mediaOverrides = [:]
            }
        )
    }

    // MARK: Versions

    @ViewBuilder
    private func versionSection(_ release: ChangelogRelease) -> some View {
        let isOpen = !closedVersions.contains(release.version)
        VStack(alignment: .leading, spacing: 14) {
            Button {
                if isOpen { closedVersions.insert(release.version) } else { closedVersions.remove(release.version) }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(verbatim: release.version)
                        .font(.system(.body, design: .monospaced, weight: .bold))
                        .foregroundStyle(colors.text)
                    if let date = Self.formattedDate(release.date) {
                        Text(verbatim: date)
                            .font(.system(.footnote, design: .monospaced))
                            .foregroundStyle(colors.muted)
                    }
                    Spacer(minLength: 0)
                    Text(verbatim: isOpen ? "[-]" : "[+]")
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(colors.muted)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: [release.version, Self.formattedDate(release.date)].compactMap { $0 }.joined(separator: ", ")))
            .accessibilityValue(isOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
            .accessibilityIdentifier("whatsNew.version.\(release.version)")

            if isOpen {
                ForEach(Array(release.sections.enumerated()), id: \.offset) { sectionIndex, section in
                    sectionView(section, release: release, sectionIndex: sectionIndex)
                }
            }
        }
        .padding(.top, 16)
        .padding(.bottom, 12)
    }

    @ViewBuilder
    private func sectionView(_ section: ChangelogSection, release: ChangelogRelease, sectionIndex: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let label = sectionLabel(section) {
                Text(verbatim: label.uppercased())
                    .font(.system(.caption, design: .monospaced, weight: .bold))
                    .tracking(0.96)
                    .foregroundStyle(sectionColor(section.kind))
                    .accessibilityLabel(Text(verbatim: label))
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("whatsNew.section.\(release.version).\(sectionIndex)")
            }
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(section.entries.enumerated()), id: \.offset) { entryIndex, entry in
                    entryView(entry, key: "\(release.version).\(sectionIndex).\(entryIndex)")
                }
            }
        }
    }

    private func sectionLabel(_ section: ChangelogSection) -> String? {
        switch section.kind {
        case .added: return String(localized: "Added")
        case .changed: return String(localized: "Changed")
        case .fixed: return String(localized: "Fixed")
        case .removed: return String(localized: "Removed")
        case .security: return String(localized: "Security")
        case .other: return section.title.isEmpty ? nil : section.title
        }
    }

    private func sectionColor(_ kind: ChangelogSection.Kind) -> Color {
        switch kind {
        case .added: return colors.link
        case .fixed: return colors.fixed
        case .changed, .removed, .security, .other: return colors.changed
        }
    }

    // MARK: Entries

    @ViewBuilder
    private func entryView(_ entry: ChangelogEntry, key: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: "-")
                .font(.system(.body, design: .monospaced))
                .foregroundStyle(colors.muted)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: entry.text)
                    .font(.body)
                    .foregroundStyle(colors.text)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("whatsNew.entry.\(key)")
                if let media = entry.media {
                    mediaBlock(media, key: key)
                }
            }
        }
    }

    @ViewBuilder
    private func mediaBlock(_ media: ChangelogMedia, key: String) -> some View {
        let isOpen = mediaOverrides[key] ?? mediaPreference ?? !media.collapsed
        let noun = Self.noun(for: media.kind)
        Button {
            mediaOverrides[key] = !isOpen
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .rotationEffect(.degrees(isOpen ? 90 : 0))
                    .accessibilityHidden(true)
                Text(verbatim: Self.toggleTitle(noun: noun, isOpen: isOpen, duration: media.duration))
                    .font(.system(.footnote, design: .monospaced, weight: .medium))
            }
            .foregroundStyle(colors.link)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(isOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
        .accessibilityIdentifier("whatsNew.mediaToggle.\(key)")

        if isOpen {
            ChangelogMediaView(media: media, colors: colors)
                .accessibilityIdentifier("whatsNew.media.\(key)")
        }
    }

    private static func noun(for kind: ChangelogMedia.Kind) -> String {
        switch kind {
        case .video: return "video"
        case .gif: return "gif"
        case .image: return "image"
        }
    }

    static func toggleTitle(noun: String, isOpen: Bool, duration: String?) -> String {
        switch (noun, isOpen) {
        case ("video", true): return String(localized: "Hide video")
        case ("gif", true): return String(localized: "Hide GIF")
        case (_, true): return String(localized: "Hide image")
        case ("video", false): return String(localized: "Show video") + (duration.map { " · \($0)" } ?? "")
        case ("gif", false): return String(localized: "Show GIF")
        default: return String(localized: "Show image")
        }
    }

    static func formattedDate(_ components: DateComponents?) -> String? {
        guard var components else { return nil }
        components.hour = 12
        guard let date = Calendar.current.date(from: components) else { return nil }
        return date.formatted(date: .abbreviated, time: .omitted)
    }

    // MARK: Footer

    private var footer: some View {
        VStack(spacing: 6) {
            Button(action: onContinue) {
                Text(mode == .whatsNew ? String(localized: "Continue") : String(localized: "Done"))
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(colors.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("whatsNew.continue")
            if mode == .whatsNew {
                Button {
                    closedVersions = Self.closedByDefault(allReleases)
                    mode = .full
                } label: {
                    Text("Full changelog")
                        .font(.subheadline)
                        .foregroundStyle(colors.link)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("whatsNew.fullChangelog")
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .overlay(alignment: .top) { colors.rule.frame(height: 1) }
    }
}

// MARK: - Colours

/// The approved changelog tokens. Dark mode lightens the accent 45% toward white so text keeps 4.5:1.
struct ChangelogColors {
    let background, text, muted, rule, mediaFill, badgeFill, badgeText, fixed, changed, link, accent: Color

    init(colorScheme: ColorScheme) {
        accent = .glassHex(0x6A3FE0)
        if colorScheme == .dark {
            background = .glassHex(0x161618); text = .glassHex(0xEDEDEF); muted = .glassHex(0xA0A0A8)
            rule = .glassHex(0x2C2C30); mediaFill = .glassHex(0x222226)
            badgeFill = .glassHex(0xEDEDEF); badgeText = .glassHex(0x161618)
            fixed = .glassHex(0xF0A35E); changed = .glassHex(0xA0A0A8); link = .glassHex(0xAD95EE)
        } else {
            background = .glassHex(0xFFFFFF); text = .glassHex(0x1C1C1E); muted = .glassHex(0x66666C)
            rule = .glassHex(0xE4E4E7); mediaFill = .glassHex(0xF1F1F4)
            badgeFill = .glassHex(0x1C1C1E); badgeText = .glassHex(0xFFFFFF)
            fixed = .glassHex(0xB4500A); changed = .glassHex(0x55555B); link = .glassHex(0x6A3FE0)
        }
    }
}

// MARK: - Media

private struct ChangelogMediaView: View {
    let media: ChangelogMedia
    let colors: ChangelogColors

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var loadedAspect: Double?
    @State private var isPlaying = false
    @State private var player: ChangelogPlayer?

    private var url: URL? { ChangelogLoader.mediaURL(for: media) }
    private var aspect: Double { media.aspectRatio ?? loadedAspect ?? 16.0 / 9.0 }
    /// Short looping clips tagged `gif` play like a GIF: muted, looping, automatic unless Reduce Motion is on.
    private var isLoopingClip: Bool { media.kind == .gif && !isGIFFile }
    private var isGIFFile: Bool { url?.pathExtension.lowercased() == "gif" }

    var body: some View {
        let width = min(310, 300 * aspect)
        ZStack(alignment: .topLeading) {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Text(verbatim: badge)
                .font(.system(size: 11, weight: .bold, design: .monospaced))
                .tracking(0.44)
                .foregroundStyle(colors.badgeText)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(colors.badgeFill, in: RoundedRectangle(cornerRadius: 4))
                .padding(8)
                .accessibilityHidden(true)
        }
        .frame(maxWidth: width)
        .aspectRatio(aspect, contentMode: .fit)
        .frame(maxHeight: 300)
        .background(colors.mediaFill)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(colors.rule, lineWidth: 1))
        .padding(.top, 4)
        .padding(.bottom, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: media.alt))
        .accessibilityAddTraits(media.kind == .image ? .isImage : [])
        .onDisappear { player?.pause(); isPlaying = false }
    }

    private var badge: String {
        switch media.kind {
        case .video: return [String(localized: "VIDEO"), media.duration].compactMap { $0 }.joined(separator: " ")
        case .gif: return "GIF"
        case .image: return String(localized: "IMAGE")
        }
    }

    @ViewBuilder
    private var content: some View {
        if let url {
            switch media.kind {
            case .image:
                ChangelogStillImage(url: url, aspect: $loadedAspect)
            case .gif where isGIFFile:
                ChangelogAnimatedImage(url: url, animates: !reduceMotion, aspect: $loadedAspect)
            case .gif, .video:
                videoContent(url: url)
            }
        } else {
            Image(systemName: "photo")
                .font(.system(size: 30))
                .foregroundStyle(colors.muted)
        }
    }

    @ViewBuilder
    private func videoContent(url: URL) -> some View {
        ZStack {
            if let player {
                ChangelogPlayerLayerView(player: player.player)
            }
            if !isPlaying {
                Circle()
                    .fill(colors.text)
                    .frame(width: 52, height: 52)
                    .overlay(
                        Image(systemName: "play.fill")
                            .font(.system(size: 20))
                            .foregroundStyle(colors.background)
                            .offset(x: 2)
                    )
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { togglePlayback() }
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(isPlaying ? String(localized: "Pause") : String(localized: "Play"))
        .task(id: url) {
            let made = ChangelogPlayer(url: url, loops: isLoopingClip)
            player = made
            if let size = await made.naturalSize(), size.height > 0 { loadedAspect = size.width / size.height }
            if isLoopingClip && !reduceMotion {
                made.play(muted: true)
                isPlaying = true
            }
        }
    }

    private func togglePlayback() {
        guard let player else { return }
        if isPlaying {
            player.pause()
            isPlaying = false
        } else {
            // A video stays silent until the reader taps it; a GIF-style clip never has sound.
            player.play(muted: isLoopingClip)
            isPlaying = true
        }
    }
}

@MainActor
private final class ChangelogPlayer {
    let player: AVQueuePlayer
    private let asset: AVURLAsset
    private var looper: AVPlayerLooper?

    init(url: URL, loops: Bool) {
        asset = AVURLAsset(url: url)
        let item = AVPlayerItem(asset: asset)
        player = AVQueuePlayer()
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        if loops {
            looper = AVPlayerLooper(player: player, templateItem: item)
        } else {
            player.insert(item, after: nil)
            player.actionAtItemEnd = .pause
        }
    }

    func naturalSize() async -> CGSize? {
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let loaded = try? await track.load(.naturalSize, .preferredTransform) else { return nil }
        let (size, transform) = loaded
        let rect = CGRect(origin: .zero, size: size).applying(transform)
        return CGSize(width: abs(rect.width), height: abs(rect.height))
    }

    func play(muted: Bool) {
        if looper == nil, let item = player.currentItem, item.currentTime() >= item.duration, item.duration.isNumeric {
            player.seek(to: .zero)
        }
        player.isMuted = muted
        player.play()
    }

    func pause() { player.pause() }
}

private struct ChangelogPlayerLayerView: UIViewRepresentable {
    let player: AVPlayer

    final class PlayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }

    func makeUIView(context: Context) -> PlayerView {
        let view = PlayerView()
        view.playerLayer.videoGravity = .resizeAspect
        view.playerLayer.player = player
        return view
    }

    func updateUIView(_ view: PlayerView, context: Context) {
        if view.playerLayer.player !== player { view.playerLayer.player = player }
    }
}

private struct ChangelogStillImage: View {
    let url: URL
    @Binding var aspect: Double?
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Color.clear
            }
        }
        .task(id: url) {
            guard let loaded = UIImage(contentsOfFile: url.path) else { return }
            image = loaded
            if loaded.size.height > 0 { aspect = loaded.size.width / loaded.size.height }
        }
    }
}

/// A real `.gif` file: animated through ImageIO, or its first frame when Reduce Motion is on.
private struct ChangelogAnimatedImage: UIViewRepresentable {
    let url: URL
    let animates: Bool
    @Binding var aspect: Double?

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView()
        view.contentMode = .scaleAspectFit
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return }
        let count = CGImageSourceGetCount(source)
        var frames: [UIImage] = []
        var duration: Double = 0
        for index in 0..<(animates ? count : min(count, 1)) {
            guard let frame = CGImageSourceCreateImageAtIndex(source, index, nil) else { continue }
            frames.append(UIImage(cgImage: frame))
            let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
            let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
            let delay = (gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double)
                ?? (gif?[kCGImagePropertyGIFDelayTime] as? Double) ?? 0.1
            duration += max(delay, 0.02)
        }
        guard let first = frames.first else { return }
        view.image = frames.count > 1 ? UIImage.animatedImage(with: frames, duration: duration) : first
        let size = first.size
        if size.height > 0, aspect == nil {
            DispatchQueue.main.async { aspect = size.width / size.height }
        }
    }
}
#endif
