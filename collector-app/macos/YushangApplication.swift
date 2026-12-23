import AppKit
import Carbon
import Darwin
import ServiceManagement

@MainActor
final class YushangApplication: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private enum YushangStopIntent {
        case yushangStop, yushangRestart, yushangChangeLAN(Bool), yushangQuit
    }

    private enum YushangVerification {
        case yushangFirstPause, yushangWaitReady, yushangWaitPause, yushangWaitExit
    }

    private struct YushangEndpoint {
        let yushangPaused: Bool
        let yushangLAN: Bool
        let yushangAddresses: [String]
    }

    private static let yushangName = "Antitone Collector"
    private static let yushangBaseURL = "http://127.0.0.1:8101"
    private static let yushangLANKey = "yushangTrustedLAN"

    private let yushangVerify: Bool
    private var yushangVerification = YushangVerification.yushangFirstPause
    private var yushangMenuItem: NSStatusItem?
    private lazy var yushangMenu = NSMenu()  // Not constructed in command-line verification.
    private var yushangChild: YushangChild?
    private var yushangGeneration: UInt64 = 0
    private var yushangExitCode: Int32?
    private var yushangEOF = false
    private var yushangRequestedLAN = false
    private var yushangPreferredLAN = false
    private var yushangEndpoint: YushangEndpoint?
    private var yushangAwaiting: YushangCommand?
    private var yushangStopIntent: YushangStopIntent?
    private var yushangStopping = false
    private var yushangSawStopped = false
    private var yushangFatal = false
    private var yushangNotice: String?
    private var yushangLoginNotice: String?
    private var yushangLoginStatus: SMAppService.Status?
    private var yushangLoginBusy = false
    private let yushangLoginQueue = DispatchQueue(label: "cc.antione.collector.yushang-login", qos: .userInitiated)
    private var yushangOpenPending = false
    private var yushangSilentLaunch = false
    private var yushangSawOpenEvent = false
    private var yushangManualReopen = false
    private var yushangStartedUI = false
    private var yushangQuitPending = false
    private var yushangConfirmingLAN = false
    private var yushangMenuTracking = false

    init(yushangVerify: Bool) {
        self.yushangVerify = yushangVerify
        super.init()
    }

    func applicationWillFinishLaunching(_ yushangNotification: Notification) {
        yushangCaptureLoginEvent()
    }

    func applicationDidFinishLaunching(_ yushangNotification: Notification) {
        yushangCaptureLoginEvent()
        yushangMenu.autoenablesItems = false
        yushangMenu.delegate = self
        let yushangItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        yushangItem.menu = yushangMenu
        yushangMenuItem = yushangItem
        yushangRender()
        // Let AppKit finish initial Apple-event delivery before deciding about a browser.
        let yushangDefaultLaunch = (yushangNotification.userInfo?[NSApplication.launchIsDefaultUserInfoKey] as? Bool) != false
        yushangReadLogin { [weak self] in
            guard let self, !self.yushangStartedUI else { return }
            self.yushangStartedUI = true
            self.yushangPreferredLAN = UserDefaults.standard.bool(forKey: Self.yushangLANKey)
            // When autostart is enabled but the OS omits launch provenance, stay quiet.
            let yushangAmbiguous = !self.yushangSawOpenEvent && self.yushangLoginStatus == .enabled
            self.yushangOpenPending = self.yushangManualReopen || (yushangDefaultLaunch && !self.yushangSilentLaunch && !yushangAmbiguous)
            self.yushangStart(yushangLAN: self.yushangPreferredLAN)
        }
    }

    func applicationShouldHandleReopen(_ yushangSender: NSApplication, hasVisibleWindows yushangVisible: Bool) -> Bool {
        guard !yushangVerify, !yushangQuitPending, !yushangIsLoginEvent() else { return false }
        yushangManualReopen = true
        guard yushangStartedUI else { return false }
        yushangOpenPending = true
        if yushangChild == nil { yushangStart(yushangLAN: yushangPreferredLAN) }
        else { yushangMaybeOpen() }
        return false // No windows to reopen; the existing instance owns the backend.
    }

    private func yushangCaptureLoginEvent() {
        if NSAppleEventManager.shared().currentAppleEvent?.eventID == AEEventID(kAEOpenApplication) {
            yushangSawOpenEvent = true
        }
        if yushangIsLoginEvent() { yushangSilentLaunch = true }
    }

    private func yushangIsLoginEvent() -> Bool {
        guard let yushangEvent = NSAppleEventManager.shared().currentAppleEvent else { return false }
        if let yushangSender = yushangEvent.attributeDescriptor(forKeyword: AEKeyword(keySenderPIDAttr))?.int32Value,
           yushangSender > 0, NSRunningApplication(processIdentifier: yushangSender)?.bundleIdentifier == "com.apple.loginwindow" {
            return true
        }
        let yushangMarkers = [AEKeyword(keyAELaunchedAsLogInItem), AEKeyword(keyAELaunchedAsServiceItem)]
        let yushangProperties = yushangEvent.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))
        return yushangMarkers.contains { yushangMarker in
            yushangEvent.paramDescriptor(forKeyword: yushangMarker) != nil ||
                yushangEvent.attributeDescriptor(forKeyword: yushangMarker) != nil ||
                yushangProperties?.enumCodeValue == yushangMarker ||
                yushangProperties?.typeCodeValue == yushangMarker ||
                yushangProperties?.paramDescriptor(forKeyword: yushangMarker) != nil
        }
    }

    func yushangBeginVerification() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) { [weak self] in
            self?.yushangFinishVerification(yushangFailure: "timeout")
        }
        yushangStart(yushangLAN: false)
    }

    private func yushangStart(yushangLAN: Bool) {
        guard yushangChild == nil, !yushangQuitPending else { return }
        yushangNotice = nil
        yushangFatal = false
        yushangExitCode = nil
        yushangEOF = false
        yushangSawStopped = false
        yushangStopping = false
        yushangAwaiting = nil
        yushangStopIntent = nil
        yushangRequestedLAN = yushangLAN
        yushangGeneration &+= 1
        let yushangToken = yushangGeneration
        guard Bundle.main.bundleIdentifier == "cc.antione.collector",
              let yushangResources = Bundle.main.resourceURL else {
            if yushangVerify { yushangFinishVerification(yushangFailure: "run-from-app-bundle") }
            yushangFatal = true
            yushangNotice = "应用安装不完整，请重新安装。"
            yushangOpenPending = false
            yushangRender()
            return
        }
        let yushangProcess = YushangChild(yushangResources: yushangResources, yushangVerify: yushangVerify,
                                         yushangLAN: yushangLAN) { [weak self] yushangEvent in
            DispatchQueue.main.async { [weak self] in
                self?.yushangOnEvent(yushangEvent, yushangToken: yushangToken)
            }
        }
        yushangChild = yushangProcess
        yushangRender()
        yushangProcess.yushangStart()
    }

    private func yushangOnEvent(_ yushangEvent: YushangChildEvent, yushangToken: UInt64) {
        guard yushangToken == yushangGeneration, yushangChild != nil else { return }
        switch yushangEvent {
        case .yushangFrame(let yushangFrame): yushangOnFrame(yushangFrame)
        case .yushangLaunchFailed:
            yushangFail("采集服务启动失败，请检查应用安装。", yushangVerifyReason: "spawn")
            yushangExitCode = -1
            yushangEOF = true
        case .yushangWriteFailed:
            yushangFail("和采集服务的连接已断开。", yushangVerifyReason: "write")
        case .yushangInvalidFrame:
            yushangFail("采集服务未能正常通信。", yushangVerifyReason: "protocol")
        case .yushangEOF:
            yushangEOF = true
            yushangChild?.yushangCloseInput()
        case .yushangExited(let yushangCode):
            yushangExitCode = yushangCode
            yushangChild?.yushangCloseInput()
        }
        if yushangEOF, let yushangCode = yushangExitCode { yushangAfterExit(yushangCode) }
        yushangRender()
    }

    private func yushangOnFrame(_ yushangFrame: YushangFrame) {
        guard !yushangFatal else { return }
        switch yushangFrame.yushangState {
        case .yushangReady, .yushangPaused:
            guard let yushangPort = yushangFrame.yushangPort,
                  let yushangLAN = yushangFrame.yushangLAN,
                  let yushangAddresses = yushangFrame.yushangAddresses,
                  yushangLAN == yushangRequestedLAN,
                  yushangVerify ? (1...65535).contains(yushangPort) && yushangPort != 8101 : yushangPort == 8101 else {
                yushangFail("采集服务返回了无效的启动状态。", yushangVerifyReason: "endpoint")
                return
            }
            guard !yushangStopping, !yushangSawStopped, yushangStopIntent == nil else { return }
            let yushangPaused = yushangFrame.yushangState == .yushangPaused
            let yushangSafeAddresses = yushangLAN ? Array(Set(yushangAddresses.filter(Self.yushangIsPrivateIPv4))).sorted() : []
            yushangEndpoint = YushangEndpoint(yushangPaused: yushangPaused, yushangLAN: yushangLAN,
                                             yushangAddresses: yushangSafeAddresses)
            if yushangVerify {
                yushangAdvanceVerification(yushangPaused: yushangPaused)
                return
            }
            // Do not persist a requested mode until this exact child reports it ready.
            if yushangPreferredLAN != yushangLAN, yushangExitCode == nil {
                yushangPreferredLAN = yushangLAN
                UserDefaults.standard.set(yushangLAN, forKey: Self.yushangLANKey)
            }
            if (yushangAwaiting == .yushangPause && yushangPaused) || (yushangAwaiting == .yushangResume && !yushangPaused) {
                yushangAwaiting = nil
            }
            yushangMaybeOpen()
        case .yushangStopping:
            yushangStopping = true
            yushangAwaiting = nil
        case .yushangStopped:
            yushangStopping = true
            yushangSawStopped = true
            yushangAwaiting = nil
            // A stopped frame is NOT permission to start another child; wait for Process exit and EOF.
        case .yushangError:
            switch yushangFrame.yushangCode {
            case "busy", "command":
                // Neither error is terminal. Never launch a replacement or commit a preference.
                let yushangBusy = yushangFrame.yushangCode == "busy"
                if yushangVerify { yushangFinishVerification(yushangFailure: yushangBusy ? "busy" : "command") }
                yushangNotice = yushangBusy ? "服务有任务正在收尾，请稍后再停。" : "未执行上一次操作，请重试。"
                yushangAwaiting = nil
                if !yushangSawStopped {
                    yushangStopping = false
                    yushangStopIntent = nil
                    if yushangQuitPending {
                        yushangQuitPending = false
                        NSApp.reply(toApplicationShouldTerminate: false)
                    }
                }
                yushangMaybeOpen()
            case "port": yushangFail("端口 8101 已被占用。此应用未接管现有服务。", yushangVerifyReason: "port")
            case "locked": yushangFail("数据目录已被另一个采集端占用。", yushangVerifyReason: "locked")
            case "data": yushangFail("无法打开采集数据目录，请检查磁盘空间和权限。", yushangVerifyReason: "data")
            case "startup": yushangFail("采集服务启动失败。", yushangVerifyReason: "startup")
            case "runtime": yushangFail("采集服务异常退出。", yushangVerifyReason: "runtime")
            default: yushangFail("采集服务未能正常通信。", yushangVerifyReason: "protocol")
            }
        }
    }

    private func yushangFail(_ yushangMessage: String, yushangVerifyReason: String) {
        if yushangVerify { yushangFinishVerification(yushangFailure: yushangVerifyReason) }
        if !yushangFatal { yushangNotice = yushangMessage }
        yushangFatal = true
        yushangOpenPending = false
        yushangChild?.yushangCloseInput()
    }

    private func yushangAfterExit(_ yushangCode: Int32) {
        if yushangVerify {
            let yushangPassed = yushangCode == 0 && yushangVerification == .yushangWaitExit && yushangSawStopped
            yushangFinishVerification(yushangFailure: yushangPassed ? nil : "unexpected-exit")
        }
        let yushangIntent = yushangStopIntent
        let yushangCleanStop = !yushangFatal && yushangCode == 0 && yushangSawStopped
        yushangChild?.yushangCloseInput()
        yushangChild = nil
        yushangStopIntent = nil
        yushangStopping = false
        yushangEndpoint = nil
        yushangAwaiting = nil
        if yushangQuitPending {
            yushangQuitPending = false
            NSApp.reply(toApplicationShouldTerminate: true)
            return
        }
        if yushangCleanStop {
            switch yushangIntent {
            case .yushangRestart: yushangStart(yushangLAN: yushangPreferredLAN); return
            case .yushangChangeLAN(let yushangNext): yushangStart(yushangLAN: yushangNext); return
            case .yushangStop where yushangOpenPending: yushangStart(yushangLAN: yushangPreferredLAN); return
            case .yushangStop, .yushangQuit, nil: break
            }
        } else if !yushangFatal {
            yushangFatal = true
            yushangNotice = "采集服务意外结束，可尝试重新启动。"
        }
        yushangOpenPending = false
    }

    private func yushangAdvanceVerification(yushangPaused: Bool) {
        switch yushangVerification {
        case .yushangFirstPause:
            guard yushangPaused else { yushangFinishVerification(yushangFailure: "not-initially-paused") }
            yushangVerification = .yushangWaitReady
            yushangChild?.yushangSend(.yushangResume)
        case .yushangWaitReady:
            guard !yushangPaused else { return }
            yushangVerification = .yushangWaitPause
            yushangChild?.yushangSend(.yushangPause)
        case .yushangWaitPause:
            guard yushangPaused else { return }
            yushangVerification = .yushangWaitExit
            yushangStopIntent = .yushangStop
            yushangChild?.yushangSend(.yushangStop)
        case .yushangWaitExit: break
        }
    }

    private func yushangFinishVerification(yushangFailure: String?) -> Never {
        let yushangText = yushangFailure.map { "VERIFY_FAILED \($0)\n" } ?? "VERIFY_OK\n"
        try? FileHandle.standardOutput.write(contentsOf: Data(yushangText.utf8))
        // An OS-level close of the private writer gives the child EOF even on timeout.
        Darwin.exit(yushangFailure == nil ? 0 : 1)
    }

    private var yushangCanReachService: Bool {
        yushangEndpoint != nil && !yushangFatal && !yushangStopping && !yushangEOF && yushangExitCode == nil
            && yushangStopIntent == nil && !yushangQuitPending
    }

    private var yushangCanControl: Bool {
        yushangCanReachService && yushangAwaiting == nil && !yushangConfirmingLAN
    }

    private func yushangMaybeOpen() {
        guard !yushangVerify, yushangOpenPending, yushangCanReachService else { return }
        yushangOpenPending = false
        yushangOpenAdmin(yushangKeys: false)
    }

    private func yushangOpenAdmin(yushangKeys: Bool) {
        guard !yushangVerify, yushangCanReachService,
              let yushangURL = URL(string: Self.yushangBaseURL + (yushangKeys ? "/admin#keys" : "/admin")) else { return }
        if !NSWorkspace.shared.open(yushangURL) {
            yushangNotice = "默认浏览器未能打开，可复制本机地址。"
            yushangRender()
        }
    }

    @objc private func yushangOpenDashboard() { yushangOpenAdmin(yushangKeys: false) }
    @objc private func yushangOpenKeys() { yushangOpenAdmin(yushangKeys: true) }
    @objc private func yushangCopyLocal() { if yushangCanReachService { yushangCopy(Self.yushangBaseURL) } }

    @objc private func yushangCopyLAN(_ yushangSender: NSMenuItem) {
        guard yushangCanReachService, let yushangAddress = yushangSender.representedObject as? String,
              let yushangEndpoint, yushangEndpoint.yushangLAN,
              yushangEndpoint.yushangAddresses.contains(yushangAddress), Self.yushangIsPrivateIPv4(yushangAddress) else { return }
        yushangCopy("http://\(yushangAddress):8101")
    }

    private func yushangCopy(_ yushangValue: String) {
        guard !yushangVerify else { return }
        let yushangPasteboard = NSPasteboard.general
        yushangPasteboard.clearContents()
        yushangPasteboard.setString(yushangValue, forType: .string)
    }

    private static func yushangIsPrivateIPv4(_ yushangValue: String) -> Bool {
        guard yushangValue.utf8.count <= 15 else { return false }
        let yushangParts = yushangValue.split(separator: ".", omittingEmptySubsequences: false)
        guard yushangParts.count == 4 else { return false }
        var yushangOctets = [UInt8]()
        for yushangPart in yushangParts {
            guard !yushangPart.isEmpty, yushangPart.utf8.allSatisfy({ (48...57).contains($0) }),
                  let yushangOctet = UInt8(yushangPart), String(yushangOctet) == yushangPart else { return false }
            yushangOctets.append(yushangOctet)
        }
        return yushangOctets[0] == 10 || (yushangOctets[0] == 172 && (16...31).contains(yushangOctets[1]))
            || (yushangOctets[0] == 192 && yushangOctets[1] == 168)
    }

    @objc private func yushangTogglePause(_ yushangSender: NSMenuItem) {
        guard yushangCanControl, let yushangEndpoint,
              yushangSender.representedObject as? Bool == yushangEndpoint.yushangPaused else { return }
        let yushangCommand: YushangCommand = yushangEndpoint.yushangPaused ? .yushangResume : .yushangPause
        yushangAwaiting = yushangCommand
        yushangNotice = nil
        yushangChild?.yushangSend(yushangCommand)
        yushangRender()
    }

    @objc private func yushangToggleService(_ yushangSender: NSMenuItem) {
        guard yushangStartedUI, !yushangConfirmingLAN,
              yushangSender.representedObject as? Bool == (yushangChild == nil) else { return }
        if yushangChild == nil {
            yushangOpenPending = true
            yushangStart(yushangLAN: yushangPreferredLAN)
        } else if yushangCanControl { yushangRequestStop(.yushangStop) }
    }

    @objc private func yushangRestart() {
        guard yushangCanControl else { return }
        yushangRequestStop(.yushangRestart)
    }

    private func yushangRequestStop(_ yushangIntent: YushangStopIntent) {
        guard let yushangChild, yushangStopIntent == nil, !yushangStopping, !yushangFatal,
              !yushangEOF, yushangExitCode == nil, yushangAwaiting == nil else { return }
        yushangStopIntent = yushangIntent
        yushangNotice = nil
        yushangChild.yushangSend(.yushangStop)
        yushangRender()
    }

    private var yushangCanChangeLAN: Bool {
        yushangStartedUI && !yushangConfirmingLAN && !yushangQuitPending && (yushangChild == nil || yushangCanControl)
    }

    @objc private func yushangToggleLAN(_ yushangSender: NSMenuItem) {
        guard yushangCanChangeLAN, let yushangWasLAN = yushangSender.representedObject as? Bool,
              yushangWasLAN == (yushangEndpoint?.yushangLAN ?? yushangPreferredLAN) else { return }
        let yushangNext = !yushangWasLAN
        if yushangNext {
            yushangConfirmingLAN = true
            let yushangAlert = NSAlert()
            yushangAlert.messageText = "启用可信局域网？"
            yushangAlert.informativeText = "局域网设备访问数据需要独立访问密钥。HTTP 不加密，密钥和数据会明文传输；仅在可信私网启用，不要把端口开放到公网。管理后台仍仅允许本机访问。采集服务将重新启动。"
            yushangAlert.addButton(withTitle: "取消")
            yushangAlert.addButton(withTitle: "启用并启动服务")
            NSApp.activate(ignoringOtherApps: true)
            let yushangConfirmed = yushangAlert.runModal() == .alertSecondButtonReturn
            yushangConfirmingLAN = false
            guard yushangConfirmed, yushangCanChangeLAN else { yushangRender(); return }
            // The previous child can stop or change state while AppKit runs its modal loop.
            guard !(yushangEndpoint?.yushangLAN ?? yushangPreferredLAN) else { return }
        }
        if yushangChild == nil { yushangStart(yushangLAN: yushangNext) }
        else { yushangRequestStop(.yushangChangeLAN(yushangNext)) }
    }

    private func yushangReadLogin(yushangCompletion: (@MainActor @Sendable () -> Void)? = nil) {
        guard !yushangVerify, !yushangLoginBusy else { return }
        yushangLoginBusy = true
        yushangLoginQueue.async { [weak self] in
            let yushangStatus = SMAppService.mainApp.status
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.yushangLoginStatus = yushangStatus
                self.yushangLoginBusy = false
                yushangCompletion?()
                self.yushangRender()
            }
        }
    }

    @objc private func yushangToggleLogin(_ yushangSender: NSMenuItem) {
        guard !yushangVerify, !yushangLoginBusy, let yushangStatus = yushangLoginStatus,
              yushangSender.representedObject as? Int == yushangStatus.rawValue else { return }
        yushangLoginBusy = true
        yushangLoginNotice = nil
        yushangRender()
        yushangLoginQueue.async { [weak self] in
            let yushangService = SMAppService.mainApp
            var yushangNotice: String?
            do {
                if yushangService.status != yushangStatus {
                    yushangNotice = "系统登录项状态已变化，请重新选择。"
                } else {
                    switch yushangStatus {
                    case .enabled, .requiresApproval: try yushangService.unregister()
                    case .notRegistered: try yushangService.register()
                    case .notFound: yushangNotice = "请从已签名的应用包设置登录自启。"
                    @unknown default: yushangNotice = "暂时无法读取系统登录项。"
                    }
                }
            } catch {
                yushangNotice = "系统未能更改登录自启，请在系统设置中检查。"
            }
            let yushangResult = yushangService.status
            DispatchQueue.main.async { [weak self, yushangNotice] in
                guard let self else { return }
                self.yushangLoginStatus = yushangResult
                self.yushangLoginNotice = yushangNotice
                self.yushangLoginBusy = false
                self.yushangRender()
            }
        }
    }

    @objc private func yushangOpenLoginSettings() {
        if !yushangVerify { SMAppService.openSystemSettingsLoginItems() }
    }

    @objc private func yushangQuit() { NSApp.terminate(nil) }

    func applicationShouldTerminate(_ yushangSender: NSApplication) -> NSApplication.TerminateReply {
        guard yushangChild != nil else { return .terminateNow }
        if yushangQuitPending { return .terminateLater }
        guard yushangAwaiting == nil, !yushangConfirmingLAN else { return .terminateCancel }
        yushangQuitPending = true
        yushangOpenPending = false
        if yushangStopIntent != nil, !yushangStopping { yushangStopIntent = .yushangQuit }
        else { yushangRequestStop(.yushangQuit) }
        yushangRender()
        return .terminateLater
    }

    func menuNeedsUpdate(_ yushangUpdating: NSMenu) {
        if yushangUpdating === yushangMenu { yushangRender() }
    }

    func menuWillOpen(_ yushangOpening: NSMenu) {
        if yushangOpening === yushangMenu {
            yushangMenuTracking = true
            yushangReadLogin()
        }
    }

    func menuDidClose(_ yushangClosing: NSMenu) {
        if yushangClosing === yushangMenu { yushangMenuTracking = false }
    }

    @discardableResult
    private func yushangAdd(_ yushangTitle: String, yushangAction: Selector? = nil, yushangEnabled: Bool = true,
                            yushangTo: NSMenu? = nil) -> NSMenuItem {
        let yushangRow = NSMenuItem(title: yushangTitle, action: yushangAction, keyEquivalent: "")
        yushangRow.target = self
        yushangRow.isEnabled = yushangAction != nil && yushangEnabled
        (yushangTo ?? yushangMenu).addItem(yushangRow)
        return yushangRow
    }

    private func yushangRender() {
        guard !yushangVerify, let yushangItem = yushangMenuItem else { return }
        let yushangStatus: String
        let yushangSymbol: String
        if yushangFatal { (yushangStatus, yushangSymbol) = ("服务异常", "exclamationmark.circle") }
        else if yushangStopping || yushangStopIntent != nil || yushangEOF && yushangChild != nil {
            (yushangStatus, yushangSymbol) = ("正在停止…", "stop.circle")
        } else if yushangAwaiting == .yushangPause { (yushangStatus, yushangSymbol) = ("正在暂停…", "pause.circle") }
        else if yushangAwaiting == .yushangResume { (yushangStatus, yushangSymbol) = ("正在恢复…", "play.circle") }
        else if let yushangEndpoint {
            (yushangStatus, yushangSymbol) = yushangEndpoint.yushangPaused ? ("采集已暂停", "pause.circle") : ("正在采集", "dot.radiowaves.left.and.right")
        } else if yushangChild != nil || !yushangStartedUI { (yushangStatus, yushangSymbol) = ("正在启动…", "ellipsis.circle") }
        else { (yushangStatus, yushangSymbol) = ("服务已停止", "stop.circle") }
        if let yushangButton = yushangItem.button {
            let yushangImage = NSImage(systemSymbolName: yushangSymbol, accessibilityDescription: yushangStatus)
            yushangImage?.isTemplate = true
            yushangButton.image = yushangImage
            yushangButton.title = yushangImage == nil ? "AC" : ""
            yushangButton.toolTip = "\(Self.yushangName) · \(yushangStatus)"
            yushangButton.setAccessibilityLabel(yushangButton.toolTip)
        }
        // Defer structural changes until the next open instead of moving rows under the pointer.
        guard !yushangMenuTracking else { return }
        yushangMenu.removeAllItems()
        yushangAdd(Self.yushangName + " · " + yushangStatus)
        if let yushangNotice { yushangAdd(yushangNotice) }
        yushangMenu.addItem(.separator())
        yushangAdd("打开管理后台", yushangAction: #selector(yushangOpenDashboard), yushangEnabled: yushangCanReachService)
        yushangAdd("管理访问密钥", yushangAction: #selector(yushangOpenKeys), yushangEnabled: yushangCanReachService)
        yushangAdd("复制本机地址 · 127.0.0.1:8101", yushangAction: #selector(yushangCopyLocal), yushangEnabled: yushangCanReachService)
        if yushangCanReachService, let yushangEndpoint, yushangEndpoint.yushangLAN {
            if yushangEndpoint.yushangAddresses.isEmpty { yushangAdd("未发现可用的私网 IPv4 地址") }
            else {
                let yushangAddresses = NSMenu(title: "复制局域网地址")
                yushangAddresses.autoenablesItems = false
                for yushangAddress in yushangEndpoint.yushangAddresses {
                    let yushangRow = yushangAdd("\(yushangAddress):8101", yushangAction: #selector(yushangCopyLAN(_:)), yushangTo: yushangAddresses)
                    yushangRow.representedObject = yushangAddress
                }
                let yushangLANRow = yushangAdd("复制局域网地址")
                yushangLANRow.submenu = yushangAddresses
                yushangLANRow.isEnabled = true
            }
        }
        yushangMenu.addItem(.separator())
        let yushangPaused = yushangEndpoint?.yushangPaused == true
        yushangAdd(yushangPaused ? "恢复采集" : "暂停采集", yushangAction: #selector(yushangTogglePause(_:)), yushangEnabled: yushangCanControl).representedObject = yushangPaused
        let yushangIsStopped = yushangChild == nil
        yushangAdd(yushangIsStopped ? "启动服务" : "停止服务", yushangAction: #selector(yushangToggleService(_:)),
                   yushangEnabled: yushangStartedUI && !yushangConfirmingLAN && (yushangIsStopped || yushangCanControl)).representedObject = yushangIsStopped
        yushangAdd("重启服务", yushangAction: #selector(yushangRestart), yushangEnabled: yushangCanControl)
        yushangMenu.addItem(.separator())
        let yushangLANMode = yushangEndpoint?.yushangLAN ?? yushangPreferredLAN
        let yushangLANRow = yushangAdd("可信局域网", yushangAction: #selector(yushangToggleLAN(_:)), yushangEnabled: yushangCanChangeLAN)
        yushangLANRow.representedObject = yushangLANMode
        yushangLANRow.state = yushangLANMode ? .on : .off
        yushangAdd(yushangLANMode ? "数据需密钥 · HTTP 明文 · 管理仅本机" : "仅本机访问 · 127.0.0.1")
        let yushangLoginRow = yushangAdd("登录时启动", yushangAction: #selector(yushangToggleLogin(_:)),
                                         yushangEnabled: yushangLoginStatus != nil && yushangLoginStatus != .notFound)
        yushangLoginRow.representedObject = yushangLoginStatus?.rawValue
        if yushangLoginStatus == .enabled { yushangLoginRow.state = .on }
        else if yushangLoginStatus == .requiresApproval {
            yushangLoginRow.state = .mixed
            yushangAdd("等待系统批准 · 打开登录项设置", yushangAction: #selector(yushangOpenLoginSettings))
        } else if yushangLoginStatus == .notFound { yushangAdd("登录自启需从已签名的应用包设置") }
        if let yushangLoginNotice { yushangAdd(yushangLoginNotice) }
        yushangMenu.addItem(.separator())
        yushangAdd("安全退出 Antitone Collector", yushangAction: #selector(yushangQuit), yushangEnabled: !yushangQuitPending && yushangAwaiting == nil && !yushangConfirmingLAN)
    }
}

@main
struct YushangMain {
    @MainActor static func main() {
        let yushangArguments = Array(CommandLine.arguments.dropFirst())
        if yushangArguments == ["--verify-app"] {
            // Use the same transport and event handlers without starting AppKit or requiring WindowServer.
            let yushangVerification = YushangApplication(yushangVerify: true)
            yushangVerification.yushangBeginVerification()
            withExtendedLifetime(yushangVerification) { dispatchMain() }
        }
        // Ignore the legacy numeric Finder argument, not arbitrary launch parameters.
        let yushangIsLegacyFinderLaunch = yushangArguments.count == 1 &&
            yushangArguments[0].range(of: #"\A-psn_[0-9]+_[0-9]+\z"#, options: .regularExpression) != nil
        guard yushangArguments.isEmpty || yushangIsLegacyFinderLaunch else {
            try? FileHandle.standardError.write(contentsOf: Data("Antitone Collector: unsupported arguments\n".utf8))
            Darwin.exit(64)
        }
        let yushangApp = NSApplication.shared
        let yushangDelegate = YushangApplication(yushangVerify: false)
        yushangApp.setActivationPolicy(.accessory)
        yushangApp.delegate = yushangDelegate
        withExtendedLifetime(yushangDelegate) { yushangApp.run() }
    }
}
