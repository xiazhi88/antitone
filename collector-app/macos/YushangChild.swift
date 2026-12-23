import Darwin
import Foundation

enum YushangCommand: String, Sendable {
    case yushangPause = "pause"
    case yushangResume = "resume"
    case yushangStop = "stop"
    case yushangStatus = "status"
}

struct YushangFrame: Decodable, Sendable {
    enum YushangState: String, Decodable, Sendable {
        case yushangReady = "ready", yushangPaused = "paused", yushangError = "error"
        case yushangStopping = "stopping", yushangStopped = "stopped"
    }

    let yushangState: YushangState
    let yushangPort: Int?
    let yushangLAN: Bool?
    let yushangAddresses: [String]?
    let yushangCode: String?

    private enum CodingKeys: String, CodingKey {
        case yushangState = "state", yushangPort = "port", yushangLAN = "lan"
        case yushangAddresses = "addresses", yushangCode = "code"
    }
}

enum YushangChildEvent: Sendable {
    case yushangLaunchFailed
    case yushangWriteFailed
    case yushangFrame(YushangFrame)
    case yushangInvalidFrame
    case yushangEOF
    case yushangExited(Int32)
}

// Process receives the Pipe objects, not their individual handles. Foundation then
// closes the parent copies of the child ends on a successful spawn. CLOEXEC on all
// ends also keeps the parent's stdin writer out of the child (including on exec).
final class YushangChild: @unchecked Sendable {
    private let yushangQueue = DispatchQueue(label: "cc.antione.collector.yushang-child", qos: .userInitiated)
    private let yushangProcess = Process()
    private let yushangInput = Pipe()
    private let yushangOutput = Pipe()
    private let yushangResources: URL
    private let yushangVerify: Bool
    private let yushangLAN: Bool
    private let yushangEmit: @Sendable (YushangChildEvent) -> Void
    private var yushangInputClosed = false  // Accessed only on yushangQueue.

    init(yushangResources: URL, yushangVerify: Bool, yushangLAN: Bool,
         yushangEmit: @escaping @Sendable (YushangChildEvent) -> Void) {
        self.yushangResources = yushangResources
        self.yushangVerify = yushangVerify
        self.yushangLAN = yushangLAN
        self.yushangEmit = yushangEmit
    }

    func yushangStart() {
        yushangQueue.async { self.yushangSpawn() }
    }

    func yushangSend(_ yushangCommand: YushangCommand) {
        yushangQueue.async {
            guard !self.yushangInputClosed else { return }
            let yushangFD = self.yushangInput.fileHandleForWriting.fileDescriptor
            let yushangBytes = Array((yushangCommand.rawValue + "\n").utf8)
            let yushangCount = yushangBytes.withUnsafeBytes { yushangBuffer in
                var yushangResult: Int
                repeat { yushangResult = Darwin.write(yushangFD, yushangBuffer.baseAddress, yushangBuffer.count) }
                while yushangResult < 0 && errno == EINTR
                return yushangResult
            }
            guard yushangCount != yushangBytes.count else { return }
            self.yushangCloseInputNow()
            self.yushangEmit(.yushangWriteFailed)
        }
    }

    func yushangCloseInput() {
        yushangQueue.async { self.yushangCloseInputNow() }
    }

    private func yushangCloseInputNow() {
        guard !yushangInputClosed else { return }
        yushangInputClosed = true
        try? yushangInput.fileHandleForWriting.close()
    }

    private func yushangSpawn() {
        let yushangHandles = [yushangInput.fileHandleForReading, yushangInput.fileHandleForWriting,
                             yushangOutput.fileHandleForReading, yushangOutput.fileHandleForWriting]
        let yushangWriter = yushangInput.fileHandleForWriting.fileDescriptor
        guard yushangHandles.allSatisfy({ fcntl($0.fileDescriptor, F_SETFD, FD_CLOEXEC) != -1 }),
              fcntl(yushangWriter, F_SETNOSIGPIPE, 1) != -1,
              fcntl(yushangWriter, F_SETFL, O_NONBLOCK) != -1 else {
            yushangCloseInputNow()
            yushangEmit(.yushangLaunchFailed)
            return
        }
        yushangProcess.executableURL = yushangResources.appendingPathComponent("runtime/bin/python3")
        yushangProcess.currentDirectoryURL = yushangResources
        var yushangArguments = ["-I", "-B", "-S", "-X", "utf8",
                                yushangResources.appendingPathComponent("host/yushang_host.py").path]
        if yushangVerify { yushangArguments.append("--verify") }
        else if yushangLAN { yushangArguments.append("--lan") }
        yushangProcess.arguments = yushangArguments
        yushangProcess.standardInput = yushangInput
        yushangProcess.standardOutput = yushangOutput
        yushangProcess.standardError = FileHandle.nullDevice
        yushangProcess.terminationHandler = { [yushangEmit] yushangFinished in
            yushangEmit(.yushangExited(yushangFinished.terminationReason == .exit ? yushangFinished.terminationStatus : -1))
        }
        do {
            try yushangProcess.run()
            DispatchQueue.global(qos: .utility).async { self.yushangRead() }
        } catch {
            yushangProcess.terminationHandler = nil
            yushangCloseInputNow()
            yushangEmit(.yushangLaunchFailed)
        }
    }

    private func yushangRead() {
        let yushangReader = yushangOutput.fileHandleForReading
        defer {
            try? yushangReader.close()
            yushangEmit(.yushangEOF)
        }
        let yushangDecoder = JSONDecoder()
        var yushangBuffer = [UInt8](repeating: 0, count: 4096)
        var yushangLine = Data()
        var yushangBroken = false
        while true {
            let yushangCount = yushangBuffer.withUnsafeMutableBytes { yushangBytes in
                Darwin.read(yushangReader.fileDescriptor, yushangBytes.baseAddress, yushangBytes.count)
            }
            if yushangCount == 0 { break }
            if yushangCount < 0 {
                if errno == EINTR { continue }
                if !yushangBroken { yushangEmit(.yushangInvalidFrame) }
                return
            }
            if yushangBroken { continue }  // Drain until EOF; never block a child on output.
            for yushangByte in yushangBuffer.prefix(yushangCount) {
                if yushangByte == 0x0A {
                    guard String(data: yushangLine, encoding: .utf8) != nil,
                          let yushangFrame = try? yushangDecoder.decode(YushangFrame.self, from: yushangLine) else {
                        yushangEmit(.yushangInvalidFrame)
                        yushangBroken = true
                        break
                    }
                    yushangEmit(.yushangFrame(yushangFrame))
                    yushangLine.removeAll(keepingCapacity: true)
                } else {
                    guard yushangLine.count < 16_384 else {
                        yushangEmit(.yushangInvalidFrame)
                        yushangBroken = true
                        break
                    }
                    yushangLine.append(yushangByte)
                }
            }
        }
        if !yushangBroken, !yushangLine.isEmpty { yushangEmit(.yushangInvalidFrame) }
    }
}
