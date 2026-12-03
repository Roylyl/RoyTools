// Adapted from Boring Notch's GPL-3.0 ContentView.swift and MusicVisualizer.swift.
import AppKit
import QuartzCore
import SwiftUI

enum NotchCompactMetrics {
    static let edgePadding: CGFloat = 14
    static let mediaSpacing: CGFloat = 8
    static let batteryReadoutWidth: CGFloat = 76
    static let hudSpacing: CGFloat = 8

    static func hudSideWidth(hovering: Bool) -> CGFloat { hovering ? 100 : 88 }

    static func hudMiddleWidth(hardwareWidth: CGFloat) -> CGFloat {
        closedWidth(hardwareWidth: hardwareWidth) - 20
    }

    static func hudWidth(hardwareWidth: CGFloat, hovering: Bool) -> CGFloat {
        hudMiddleWidth(hardwareWidth: hardwareWidth) + 2 * (hudSideWidth(hovering: hovering) + hudSpacing + edgePadding)
    }

    static func batteryMiddleWidth(hardwareWidth: CGFloat) -> CGFloat {
        closedWidth(hardwareWidth: hardwareWidth) + 10
    }

    static func batteryWidth(hardwareWidth: CGFloat, title: String) -> CGFloat {
        let font = NSFont.preferredFont(forTextStyle: .subheadline)
        let textWidth = (title as NSString).size(withAttributes: [.font: font]).width.rounded(.up)
        return 2 * edgePadding + textWidth + batteryMiddleWidth(hardwareWidth: hardwareWidth) + batteryReadoutWidth
    }

    static func width(hardwareWidth: CGFloat, height: CGFloat, hasMusic: Bool) -> CGFloat {
        if hasMusic {
            return mediaMiddleWidth(hardwareWidth: hardwareWidth) + 2 * (mediaSide(height: height) + mediaSpacing + edgePadding)
        }
        return closedWidth(hardwareWidth: hardwareWidth) - 20 + 2 * edgePadding
    }

    static func mediaMiddleWidth(hardwareWidth: CGFloat) -> CGFloat {
        closedWidth(hardwareWidth: hardwareWidth) - 6
    }

    static func mediaSide(height: CGFloat) -> CGFloat {
        max(0, height - 12)
    }

    private static func closedWidth(hardwareWidth: CGFloat) -> CGFloat {
        hardwareWidth > 0 ? hardwareWidth + 4 : 185
    }
}

struct NotchCompactSpectrum: NSViewRepresentable {
    let playing: Bool

    func makeNSView(context: Context) -> SpectrumView {
        SpectrumView(frame: .zero)
    }

    func updateNSView(_ view: SpectrumView, context: Context) {
        view.setPlaying(playing)
    }

    static func dismantleNSView(_ view: SpectrumView, coordinator: ()) {
        view.setPlaying(false)
    }

    final class SpectrumView: NSView {
        private let bars = (0..<4).map { _ in CALayer() }
        private var scales = Array(repeating: CGFloat(0.35), count: 4)
        private var timer: Timer?

        override init(frame frameRect: NSRect) {
            super.init(frame: frameRect)
            wantsLayer = true
            for bar in bars {
                bar.backgroundColor = NSColor.white.cgColor
                bar.cornerRadius = 1
                bar.transform = CATransform3DMakeScale(1, 0.35, 1)
                layer?.addSublayer(bar)
            }
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layout() {
            super.layout()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            for (index, bar) in bars.enumerated() {
                bar.bounds = CGRect(x: 0, y: 0, width: 2, height: bounds.height)
                bar.position = CGPoint(x: CGFloat(index * 4 + 1), y: bounds.midY)
            }
            CATransaction.commit()
        }

        func setPlaying(_ playing: Bool) {
            guard playing else {
                timer?.invalidate()
                timer = nil
                for (index, bar) in bars.enumerated() {
                    scales[index] = 0.35
                    bar.removeAllAnimations()
                    bar.transform = CATransform3DMakeScale(1, 0.35, 1)
                }
                return
            }
            guard timer == nil else { return }
            let timer = Timer(timeInterval: 0.3, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.animate() }
            }
            self.timer = timer
            RunLoop.main.add(timer, forMode: .common)
        }

        private func animate() {
            for (index, bar) in bars.enumerated() {
                let next = CGFloat.random(in: 0.35...1)
                let animation = CABasicAnimation(keyPath: "transform.scale.y")
                animation.fromValue = scales[index]
                animation.toValue = next
                animation.duration = 0.3
                animation.autoreverses = true
                animation.fillMode = .forwards
                animation.isRemovedOnCompletion = false
                animation.preferredFrameRateRange = CAFrameRateRange(minimum: 24, maximum: 24, preferred: 24)
                scales[index] = next
                bar.add(animation, forKey: "scaleY")
            }
        }
    }
}
