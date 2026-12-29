import AVFoundation
import os
import UIKit
import VideoToolbox

/// What the log and the compat probe record about the phone: the exact iOS version and build, the model, the chip,
/// memory, and whether VideoToolbox has a hardware decoder for each movie format.
enum DeviceInfo {
    static func sysctlString(_ name: String) -> String? {
        var size = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &buffer, &size, nil, 0) == 0 else { return nil }
        return String(cString: buffer)
    }

    static func sysctlInt(_ name: String) -> Int64? {
        var value: Int64 = 0   // a 32-bit answer fills the low half
        var size = MemoryLayout<Int64>.size
        guard sysctlbyname(name, &value, &size, nil, 0) == 0 else { return nil }
        return value
    }

    static var isSimulator: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }

    /// "iPhone17,3" on an iPhone 16. In the simulator, the model it stands for.
    static var modelIdentifier: String {
        if let sim = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return sim }
        return sysctlString("hw.machine") ?? "unknown"
    }

    /// The models this build is aimed at, by name and chip. Any other model is logged by its identifier alone.
    private static let known: [String: (name: String, chip: String)] = [
        // iPhone 11 & SE 2
        "iPhone12,1": ("iPhone 11", "A13 Bionic"),
        "iPhone12,3": ("iPhone 11 Pro", "A13 Bionic"),
        "iPhone12,5": ("iPhone 11 Pro Max", "A13 Bionic"),
        "iPhone12,8": ("iPhone SE (2nd gen)", "A13 Bionic"),
        // iPhone 12
        "iPhone13,1": ("iPhone 12 mini", "A14 Bionic"),
        "iPhone13,2": ("iPhone 12", "A14 Bionic"),
        "iPhone13,3": ("iPhone 12 Pro", "A14 Bionic"),
        "iPhone13,4": ("iPhone 12 Pro Max", "A14 Bionic"),
        // iPhone 13 & SE 3
        "iPhone14,2": ("iPhone 13 Pro", "A15 Bionic"),
        "iPhone14,3": ("iPhone 13 Pro Max", "A15 Bionic"),
        "iPhone14,4": ("iPhone 13 mini", "A15 Bionic"),
        "iPhone14,5": ("iPhone 13", "A15 Bionic"),
        "iPhone14,6": ("iPhone SE (3rd gen)", "A15 Bionic"),
        // iPhone 14
        "iPhone14,7": ("iPhone 14", "A15 Bionic"),
        "iPhone14,8": ("iPhone 14 Plus", "A15 Bionic"),
        "iPhone15,2": ("iPhone 14 Pro", "A16 Bionic"),
        "iPhone15,3": ("iPhone 14 Pro Max", "A16 Bionic"),
        // iPhone 15
        "iPhone15,4": ("iPhone 15", "A16 Bionic"),
        "iPhone15,5": ("iPhone 15 Plus", "A16 Bionic"),
        "iPhone16,1": ("iPhone 15 Pro", "A17 Pro"),
        "iPhone16,2": ("iPhone 15 Pro Max", "A17 Pro"),
        // iPhone 16
        "iPhone17,1": ("iPhone 16 Pro", "A18 Pro"),
        "iPhone17,2": ("iPhone 16 Pro Max", "A18 Pro"),
        "iPhone17,3": ("iPhone 16", "A18"),
        "iPhone17,4": ("iPhone 16 Plus", "A18"),
        "iPhone17,5": ("iPhone 16e", "A18"),
        // iPhone 17 & Air
        "iPhone18,1": ("iPhone 17 Pro", "A19 Pro"),
        "iPhone18,2": ("iPhone 17 Pro Max", "A19 Pro"),
        "iPhone18,3": ("iPhone 17", "A19"),
        "iPhone18,4": ("iPhone Air", "A19 Pro"),
        "iPhone18,5": ("iPhone 17e", "A19"),
        // iPad
        "iPad12,1": ("iPad (9th gen)", "A13 Bionic"),
        "iPad12,2": ("iPad (9th gen)", "A13 Bionic"),
        "iPad13,18": ("iPad (10th gen)", "A14 Bionic"),
        "iPad13,19": ("iPad (10th gen)", "A14 Bionic"),
        "iPad15,7": ("iPad (11th gen)", "A16"),
        "iPad15,8": ("iPad (11th gen)", "A16"),
        // iPad mini
        "iPad14,1": ("iPad mini (6th gen)", "A15 Bionic"),
        "iPad14,2": ("iPad mini (6th gen)", "A15 Bionic"),
        "iPad16,1": ("iPad mini (7th gen)", "A17 Pro"),
        "iPad16,2": ("iPad mini (7th gen)", "A17 Pro"),
        // iPad Air
        "iPad13,1": ("iPad Air (4th gen)", "A14 Bionic"),
        "iPad13,2": ("iPad Air (4th gen)", "A14 Bionic"),
        "iPad13,16": ("iPad Air (5th gen)", "M1"),
        "iPad13,17": ("iPad Air (5th gen)", "M1"),
        "iPad14,8": ("iPad Air 11-inch (M2)", "M2"),
        "iPad14,9": ("iPad Air 11-inch (M2)", "M2"),
        "iPad14,10": ("iPad Air 13-inch (M2)", "M2"),
        "iPad14,11": ("iPad Air 13-inch (M2)", "M2"),
        "iPad15,3": ("iPad Air 11-inch (M3)", "M3"),
        "iPad15,4": ("iPad Air 11-inch (M3)", "M3"),
        "iPad15,5": ("iPad Air 13-inch (M3)", "M3"),
        "iPad15,6": ("iPad Air 13-inch (M3)", "M3"),
        // iPad Pro
        "iPad13,4": ("iPad Pro 11-inch (M1)", "M1"),
        "iPad13,5": ("iPad Pro 11-inch (M1)", "M1"),
        "iPad13,6": ("iPad Pro 11-inch (M1)", "M1"),
        "iPad13,7": ("iPad Pro 11-inch (M1)", "M1"),
        "iPad13,8": ("iPad Pro 12.9-inch (M1)", "M1"),
        "iPad13,9": ("iPad Pro 12.9-inch (M1)", "M1"),
        "iPad13,10": ("iPad Pro 12.9-inch (M1)", "M1"),
        "iPad13,11": ("iPad Pro 12.9-inch (M1)", "M1"),
        "iPad14,3": ("iPad Pro 11-inch (M2)", "M2"),
        "iPad14,4": ("iPad Pro 11-inch (M2)", "M2"),
        "iPad14,5": ("iPad Pro 12.9-inch (M2)", "M2"),
        "iPad14,6": ("iPad Pro 12.9-inch (M2)", "M2"),
        "iPad16,3": ("iPad Pro 11-inch (M4)", "M4"),
        "iPad16,4": ("iPad Pro 11-inch (M4)", "M4"),
        "iPad16,5": ("iPad Pro 13-inch (M4)", "M4"),
        "iPad16,6": ("iPad Pro 13-inch (M4)", "M4"),
    ]
    static var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    static var deviceKind: String { isPad ? "iPad" : "iPhone" }
    static var modelName: String { known[modelIdentifier]?.name ?? modelIdentifier }
    static var chipName: String {
        if isSimulator { return "simulator on \(sysctlString("machdep.cpu.brand_string") ?? "a Mac")" }
        return known[modelIdentifier]?.chip ?? sysctlString("machdep.cpu.brand_string") ?? "unknown"
    }

    static func fourCC(_ s: String) -> CMVideoCodecType {
        s.utf8.reduce(CMVideoCodecType(0)) { ($0 << 8) | CMVideoCodecType($1) }
    }
    static func hardwareDecode(_ code: String) -> Bool { VTIsHardwareDecodeSupported(fourCC(code)) }
    static var supportsAV1: Bool { hardwareDecode("av01") }

    /// Bytes this app may still take before iOS ends it, and what it holds now. (The page lives in WebKit's own content
    /// process, whose memory is not in these numbers; these are the shell's.)
    static var availableMemory: Int64 { Int64(os_proc_available_memory()) }
    static var footprint: Int64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? Int64(info.phys_footprint) : -1
    }
    static func mb(_ bytes: Int64) -> String { String(format: "%.0f MB", Double(bytes) / 1_048_576) }
    static func memorySummary() -> String {
        "app footprint \(mb(footprint)), available to app \(mb(availableMemory)), physical \(mb(Int64(ProcessInfo.processInfo.physicalMemory)))"
    }

    static func freeDisk() -> Int64? {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        if let v = try? home.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage, v > 0 {
            return v
        }
        if let v = try? home.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity { return Int64(v) }
        return nil
    }

    static func snapshot() -> [String: Any] {
        let p = ProcessInfo.processInfo
        let v = p.operatingSystemVersion
        let screen = UIScreen.main
        var d: [String: Any] = [
            "app": Config.version,
            "commit": Config.gitCommit,
            "bundleID": Config.bundleID,
            "simulator": isSimulator,
            "isPad": isPad,
            "system": "\(UIDevice.current.systemName) \(v.majorVersion).\(v.minorVersion).\(v.patchVersion)",
            "systemBuild": sysctlString("kern.osversion") ?? "",
            "model": modelIdentifier,
            "modelName": modelName,
            "chip": chipName,
            "cpuBrand": sysctlString("machdep.cpu.brand_string") ?? "",
            "cpuFamily": String(format: "0x%08llx", UInt64(bitPattern: sysctlInt("hw.cpufamily") ?? 0) & 0xffff_ffff),
            "cores": p.processorCount,
            "physicalMemoryMB": Int(p.physicalMemory / 1_048_576),
            "availableMemoryMB": Int(availableMemory / 1_048_576),
            "screenPoints": "\(Int(screen.bounds.width))x\(Int(screen.bounds.height))",
            "screenScale": Double(screen.scale),
            "maxFPS": screen.maximumFramesPerSecond,
            "lowPowerMode": p.isLowPowerModeEnabled,
            "thermalState": p.thermalState.rawValue,
            "hardwareDecodeAV1": supportsAV1,
            "hardwareDecodeHEVC": hardwareDecode("hvc1"),
            "hardwareDecodeH264": hardwareDecode("avc1"),
            "preferredMovieCodec": Config.resolvedMovieCodec,
            "locale": Locale.current.identifier,
        ]
        if let free = freeDisk() { d["freeDiskMB"] = Int(free / 1_048_576) }
        if let host = sysctlString("hw.model"), isSimulator { d["simulatorHost"] = host }
        return d
    }

    static func logHeader() {
        let d = snapshot()
        let line = d.keys.sorted().map { "\($0)=\(d[$0]!)" }.joined(separator: ", ")
        tlog("device", line)
    }
}
