// Adapted from Boring Notch's InlineHUD, OpenNotchHUD and DraggableProgressBar (GPL-3.0).
import SwiftUI

private extension NotchHUD {
    var displayedValue: Double { isMuted ? 0 : min(1, max(0, value)) }

    func symbolName(expanded: Bool) -> String {
        let level = displayedValue
        switch kind {
        case .volume:
            if level == 0 { return "speaker.slash" }
            if level <= (expanded ? 0.33 : 0.3) { return "speaker.wave.1" }
            if level <= (expanded ? 0.66 : 0.8) { return "speaker.wave.2" }
            return "speaker.wave.3"
        case .displayBrightness:
            if expanded { return "sun.max.fill" }
            return level > 0.6 ? "sun.max" : "sun.min"
        case .keyboardBrightness:
            return level > 0.5 ? "light.max" : "light.min"
        }
    }
}

struct NotchInlineHUD: View {
    let hud: NotchHUD
    let hovering: Bool
    let closedHeight: CGFloat
    let middleWidth: CGFloat
    let expand: () -> Void
    let adjust: (Double) -> Void

    var body: some View {
        let side = NotchCompactMetrics.hudSideWidth(hovering: hovering)
        let height = max(0, closedHeight - (hovering ? 0 : 12))
        HStack(spacing: NotchCompactMetrics.hudSpacing) {
            Image(systemName: hud.symbolName(expanded: false))
                .contentTransition(.interpolate)
                .symbolVariant(.fill)
                .frame(width: 20, height: 15, alignment: hud.kind == .volume ? .leading : .center)
                .frame(width: side, height: height, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture(perform: expand)
                .accessibilityLabel("展开RoyTools刘海")

            Rectangle()
                .fill(.black)
                .frame(width: middleWidth)
                .onTapGesture(perform: expand)

            NotchHUDProgressBar(hud: hud, adjust: adjust)
                .padding(.trailing, 4)
                .frame(width: side, height: height)
        }
        .frame(height: closedHeight + (hovering ? 8 : 0))
    }
}

struct NotchOpenHUD: View {
    let hud: NotchHUD
    let adjust: (Double) -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: hud.symbolName(expanded: true))
                .contentTransition(hud.kind == .displayBrightness ? .symbolEffect : .interpolate)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 20)
            NotchHUDProgressBar(hud: hud, adjust: adjust)
                .frame(width: 65)
            Text("\(Int(hud.displayedValue * 100))%")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.gray)
                .monospacedDigit()
                .frame(width: 35, alignment: .trailing)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Capsule().fill(.black).stroke(.white.opacity(0.1), lineWidth: 1))
    }
}

struct NotchHUDProgressBar: View {
    let hud: NotchHUD
    let adjust: (Double) -> Void
    @State private var dragging = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(.tertiary)
                Capsule()
                    .fill(.white)
                    .frame(width: geometry.size.width * hud.displayedValue)
                    .opacity(hud.displayedValue == 0 ? 0 : 1)
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { event in
                    guard geometry.size.width > 0 else { return }
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
                        dragging = true
                        adjust(min(1, max(0, event.location.x / geometry.size.width)))
                    }
                }
                .onEnded { _ in
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) { dragging = false }
                })
        }
        .frame(height: dragging ? 8 : 5)
        .animation(reduceMotion ? nil : (dragging ? .smooth(duration: 0.3) : .smooth), value: hud.displayedValue)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(hud.kind.title)
        .accessibilityValue(hud.isMuted ? "已静音" : "\(Int(hud.displayedValue * 100))%")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: adjust(min(1, hud.displayedValue + 1.0 / 16))
            case .decrement: adjust(max(0, hud.displayedValue - 1.0 / 16))
            @unknown default: break
            }
        }
    }
}
