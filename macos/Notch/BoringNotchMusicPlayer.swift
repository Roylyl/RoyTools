//
//  NotchHomeView.swift
//  boringNotch
//
//  Created by Hugo Persson on 2024-08-18.
//  Modified by Harsh Vardhan Goswami & Richard Kunkli & Mustafa Ramadan
//
//  Adapted from Boring Notch (GPL-3.0), revision 71f0d7d, for RoyTools.
//  Uses RoyTools playback snapshots and five fixed media actions.

import AppKit
import SwiftUI

@MainActor
struct MusicPlayerView: View {
    let media: RoyToolsNotchMedia
    let artwork: NotchArtwork?
    let sourceIcon: NSImage?
    let albumArtNamespace: Namespace.ID
    let onCommand: (String, Double?) -> Void

    var body: some View {
        HStack {
            AlbumArtView(media: media, artwork: artwork?.image, sourceIcon: sourceIcon,
                         albumArtNamespace: albumArtNamespace) {
                onCommand("showApplication", nil)
            }
            .padding(.all, 5)
            MusicControlsView(media: media, color: artwork?.accent, onCommand: onCommand)
                .drawingGroup().compositingGroup()
        }
    }
}

private struct AlbumArtView: View {
    let media: RoyToolsNotchMedia
    let artwork: NSImage?
    let sourceIcon: NSImage?
    let albumArtNamespace: Namespace.ID
    let openMusicApp: () -> Void
    private let openedCornerRadius: CGFloat = 13

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            albumArtBackground
            albumArtButton
        }
    }

    @ViewBuilder
    private var albumArtBackground: some View {
        if let cover = artwork ?? sourceIcon {
            Image(nsImage: cover)
                .resizable()
                .contentTransition(.opacity)
                .clipped()
                .clipShape(RoundedRectangle(cornerRadius: openedCornerRadius))
                .aspectRatio(1, contentMode: .fit)
                .scaleEffect(x: 1.3, y: 1.4)
                .rotationEffect(.degrees(92))
                .blur(radius: 40)
                .opacity(media.isPlaying ? 0.5 : 0)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private var albumArtButton: some View {
        ZStack {
            Button(action: openMusicApp) {
                ZStack(alignment: .bottomTrailing) {
                    albumArtImage
                    appIconOverlay
                }
            }
            .buttonStyle(PlainButtonStyle())
            .scaleEffect(media.isPlaying ? 1 : 0.85)
            .accessibilityLabel("打开播放器")

            albumArtDarkOverlay
        }
    }

    private var albumArtDarkOverlay: some View {
        Rectangle()
            .aspectRatio(1, contentMode: .fit)
            .foregroundColor(.black)
            .opacity(media.isPlaying ? 0 : 0.8)
            .blur(radius: 50)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private var albumArtImage: some View {
        Group {
            if let cover = artwork ?? sourceIcon {
                Image(nsImage: cover).resizable().contentTransition(.opacity)
            } else {
                Color.white.opacity(0.1).overlay { Image(systemName: "music.note") }
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .matchedGeometryEffect(id: "albumArt", in: albumArtNamespace)
        .clipped()
        .clipShape(RoundedRectangle(cornerRadius: openedCornerRadius))
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var appIconOverlay: some View {
        if artwork != nil, let sourceIcon {
            Image(nsImage: sourceIcon)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .frame(width: 30, height: 30)
                .offset(x: 10, y: 10)
                .transition(.scale.combined(with: .opacity))
                .zIndex(2)
                .accessibilityHidden(true)
        }
    }
}

private struct MusicControlsView: View {
    let media: RoyToolsNotchMedia
    let color: NSColor?
    let onCommand: (String, Double?) -> Void

    @State private var sliderValue: Double = 0
    @State private var dragging = false
    @State private var lastDragged: Date = .distantPast

    var body: some View {
        VStack(alignment: .leading) {
            songInfoAndSlider
            slotToolbar
        }
        .buttonStyle(PlainButtonStyle())
        .onChange(of: media.positionTimestamp, initial: true) { _, _ in
            let now = Date()
            if !dragging, now.timeIntervalSince(lastDragged) >= 1 { sliderValue = media.position(at: now) }
        }
        .onChange(of: media.title) { _, _ in
            dragging = false
            lastDragged = .distantPast
            sliderValue = media.position(at: Date())
        }
    }

    private var songInfoAndSlider: some View {
        GeometryReader { geo in
            VStack(alignment: .leading, spacing: 4) {
                songInfo(width: geo.size.width)
                musicSlider
            }
        }
        .padding(.top, 10)
        .padding(.leading, 5)
    }

    private func songInfo(width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            MarqueeText(.constant(media.hasTrack ? media.title : "暂无播放"), font: .headline, nsFont: .headline,
                        textColor: .white, frameWidth: width)
            MarqueeText(.constant(media.artist), font: .headline, nsFont: .headline,
                        textColor: color.map(Color.init(nsColor:)) ?? .gray, frameWidth: width)
                .fontWeight(.medium)
        }
    }

    private var musicSlider: some View {
        TimelineView(.animation(minimumInterval: 0.1, paused: !media.isPlaying)) { timeline in
            MusicSliderView(
                sliderValue: $sliderValue,
                duration: max(0, media.duration),
                lastDragged: $lastDragged,
                color: color,
                dragging: $dragging,
                currentDate: timeline.date,
                position: media.position(at: timeline.date)
            ) { newValue in
                onCommand("seek", newValue)
            }
            .padding(.top, 5)
            .frame(height: 36)
        }
    }

    private var slotToolbar: some View {
        HStack(spacing: 6) {
            HoverButton(icon: "shuffle", iconColor: media.isShuffled ? .red : .primary, scale: .medium, title: "随机播放") {
                onCommand("shuffle", nil)
            }
            HoverButton(icon: "backward.fill", scale: .medium, title: "上一首") { onCommand("previous", nil) }
                .disabled(!media.canPrevious).opacity(media.canPrevious ? 1 : 0.35)
            HoverButton(icon: media.isPlaying ? "pause.fill" : "play.fill", scale: .large,
                        title: media.isPlaying ? "暂停" : "播放") { onCommand("togglePlayback", nil) }
            HoverButton(icon: "forward.fill", scale: .medium, title: "下一首") { onCommand("next", nil) }
                .disabled(!media.canNext).opacity(media.canNext ? 1 : 0.35)
            HoverButton(icon: media.repeatMode == 2 ? "repeat.1" : "repeat",
                        iconColor: media.repeatMode == 0 ? .primary : .red, scale: .medium, title: "重复播放") {
                onCommand("repeat", nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .center)
    }
}

private struct MusicSliderView: View {
    @Binding var sliderValue: Double
    let duration: Double
    @Binding var lastDragged: Date
    let color: NSColor?
    @Binding var dragging: Bool
    let currentDate: Date
    let position: Double
    let onValueChange: (Double) -> Void

    var body: some View {
        VStack {
            CustomSlider(
                value: $sliderValue,
                range: 0...duration,
                color: color.map(Color.init(nsColor:)) ?? .white,
                dragging: $dragging,
                lastDragged: $lastDragged,
                onValueChange: onValueChange
            )
            .frame(height: 10, alignment: .center)

            HStack {
                Text(timeString(from: sliderValue))
                Spacer()
                Text(timeString(from: duration))
            }
            .fontWeight(.medium)
            .foregroundColor(color.map(Color.init(nsColor:)) ?? .gray)
            .font(.caption)
        }
        .onChange(of: currentDate) {
            guard !dragging, currentDate.timeIntervalSince(lastDragged) >= 1 else { return }
            sliderValue = min(position, duration)
        }
    }

    func timeString(from seconds: Double) -> String {
        let totalMinutes = Int(seconds) / 60
        let remainingSeconds = Int(seconds) % 60
        let hours = totalMinutes / 60
        let minutes = totalMinutes % 60

        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, remainingSeconds)
        } else {
            return String(format: "%d:%02d", minutes, remainingSeconds)
        }
    }
}

private struct CustomSlider: View {
    @Binding var value: Double
    var range: ClosedRange<Double>
    var color: Color = .white
    @Binding var dragging: Bool
    @Binding var lastDragged: Date
    var onValueChange: ((Double) -> Void)?

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let height = CGFloat(dragging ? 9 : 5)
            let rangeSpan = range.upperBound - range.lowerBound

            let progress = rangeSpan == .zero ? 0 : (value - range.lowerBound) / rangeSpan
            let filledTrackWidth = min(max(progress, 0), 1) * width

            ZStack(alignment: .leading) {
                Rectangle()
                    .fill(.gray.opacity(0.3))
                    .frame(height: height)

                Rectangle()
                    .fill(color)
                    .frame(width: filledTrackWidth, height: height)
            }
            .cornerRadius(height / 2)
            .frame(height: 10)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { gesture in
                        guard rangeSpan > 0, width > 0 else { return }
                        withAnimation { dragging = true }
                        let newValue = range.lowerBound + Double(gesture.location.x / width) * rangeSpan
                        value = min(max(newValue, range.lowerBound), range.upperBound)
                    }
                    .onEnded { _ in
                        guard dragging else { return }
                        onValueChange?(value)
                        dragging = false
                        lastDragged = Date()
                    }
            )
            .animation(.spring(response: 0.35, dampingFraction: 0.7), value: dragging)
            .accessibilityLabel("播放进度")
            .accessibilityValue(value.formatted(.number.precision(.fractionLength(0))) + "秒")
            .accessibilityAdjustableAction { direction in
                guard rangeSpan > 0 else { return }
                switch direction {
                case .increment: value = min(range.upperBound, value + 5)
                case .decrement: value = max(range.lowerBound, value - 5)
                @unknown default: return
                }
                onValueChange?(value)
                lastDragged = Date()
            }
        }
    }
}
