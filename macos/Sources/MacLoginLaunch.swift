import Foundation

enum MacLoginLaunch {
    static let hostIdentifier = "com.roylyl.tools.mac"
    static let helperIdentifier = "com.roylyl.tools.mac.login"
    static let argument = "--roytools-login"
    static let notchKey = "com.roylyl.tools.mac.login.notch"
    static let proxyKey = "com.roylyl.tools.mac.login.proxy"

    static var isSilent: Bool { ProcessInfo.processInfo.arguments.contains(argument) }
}
