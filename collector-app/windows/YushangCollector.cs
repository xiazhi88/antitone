using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Antitone Collector")]
[assembly: AssemblyProduct("Antitone Collector")]
[assembly: AssemblyDescription("Antitone Collector system tray application")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("1.0.0")]

internal static class YushangCollector
{
    internal const string YushangTitle = "Antitone Collector";
    internal const int YushangPort = 8101;
    internal const string YushangOrigin = "http://127.0.0.1:8101";
    internal static readonly string YushangDirectory = AppDomain.CurrentDomain.BaseDirectory;
    internal static readonly string YushangExe = Assembly.GetExecutingAssembly().Location;

    [STAThread]
    private static int Main(string[] yushangArgs)
    {
        if (yushangArgs.Length == 1 && yushangArgs[0] == "--verify-app")
        {
            try { return YushangVerify(); }
            catch (Exception) { return 1; }
        }
        bool yushangLogin = yushangArgs.Length == 1 && yushangArgs[0] == "--login";
        if (yushangArgs.Length != 0 && !yushangLogin) return 2;

        try
        {
            string yushangSid;
            using (WindowsIdentity yushangIdentity = WindowsIdentity.GetCurrent())
                yushangSid = yushangIdentity.User.Value;
            // Globally exclude a second tray for this SID, but signal only within its local session.
            string yushangMutexName = @"Global\Antitone.Collector.Tray.1." + yushangSid;
            string yushangEventName = @"Local\Antitone.Collector.Show.1." + yushangSid;
            bool yushangOwner;
            using (Mutex yushangMutex = new Mutex(true, yushangMutexName, out yushangOwner))
            {
                if (!yushangOwner)
                {
                    if (!yushangLogin) YushangActivate(yushangEventName);
                    return 0;
                }
                try
                {
                    using (EventWaitHandle yushangActivation = new EventWaitHandle(false, EventResetMode.AutoReset, yushangEventName))
                    {
                        Application.EnableVisualStyles();
                        Application.SetCompatibleTextRenderingDefault(false);
                        using (YushangTray yushangTray = new YushangTray(yushangActivation, yushangLogin))
                            Application.Run(yushangTray);
                    }
                }
                finally { yushangMutex.ReleaseMutex(); }
            }
            return 0;
        }
        catch (Exception)
        {
            if (!yushangLogin)
                MessageBox.Show("采集端托盘未能启动。请关闭旧托盘后再试。", YushangTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void YushangActivate(string yushangEventName)
    {
        try
        {
            using (EventWaitHandle yushangExisting = EventWaitHandle.OpenExisting(yushangEventName, EventWaitHandleRights.Modify))
                if (yushangExisting.Set()) return;
        }
        catch (WaitHandleCannotBeOpenedException) { }
        catch (UnauthorizedAccessException) { }
        MessageBox.Show("当前账户已有采集端托盘在运行。请从原登录会话的托盘打开它。", YushangTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private static int YushangVerify()
    {
        Stopwatch yushangClock = Stopwatch.StartNew();
        YushangChild yushangChild = YushangChild.YushangLaunch(false, true);
        int yushangStep = 0;
        int yushangVerifyPort = 0;
        bool yushangStopped = false, yushangExitSeen = false;
        try
        {
            while (yushangClock.ElapsedMilliseconds < 42500)
            {
                YushangNotice yushangNotice;
                if (!yushangChild.YushangRead(out yushangNotice))
                {
                    Thread.Sleep(15);
                    continue;
                }
                if (yushangNotice.YushangState == "exit")
                {
                    yushangExitSeen = true;
                    return yushangStep == 3 && yushangStopped && yushangNotice.YushangExitCode == 0 ? 0 : 1;
                }
                if (yushangStep == 3 && yushangNotice.YushangState == "stopping" && !yushangStopped) continue;
                if (yushangStep == 3 && yushangNotice.YushangState == "stopped" && !yushangStopped)
                {
                    yushangStopped = true;
                    continue;
                }
                if (yushangStep >= 3 || yushangNotice.YushangState != (yushangStep == 1 ? "ready" : "paused") || yushangNotice.YushangLan || yushangNotice.YushangPort == YushangPort)
                    return 1;
                if (yushangStep == 0) yushangVerifyPort = yushangNotice.YushangPort;
                if (yushangNotice.YushangPort != yushangVerifyPort || !yushangChild.YushangSend(yushangStep == 0 ? "resume" : yushangStep == 1 ? "pause" : "stop"))
                    return 1;
                yushangStep++;
            }
            return 1;
        }
        finally
        {
            if (!yushangExitSeen)
            {
                if (yushangStep < 3) yushangChild.YushangSend("stop");
                yushangChild.YushangCloseInput();
                yushangChild.YushangWait((int)Math.Max(0L, 44750L - yushangClock.ElapsedMilliseconds));
            }
            yushangChild.YushangDispose();
        }
    }
}

internal sealed class YushangNotice
{
    internal readonly string YushangState;
    internal readonly string YushangCode;
    internal readonly int YushangPort;
    internal readonly bool YushangLan;
    internal readonly string[] YushangAddresses;
    internal readonly int YushangExitCode;

    internal YushangNotice(string yushangState, string yushangCode = null, int yushangPort = 0, bool yushangLan = false, string[] yushangAddresses = null, int yushangExitCode = -1)
    {
        YushangState = yushangState;
        YushangCode = yushangCode;
        YushangPort = yushangPort;
        YushangLan = yushangLan;
        YushangAddresses = yushangAddresses ?? new string[0];
        YushangExitCode = yushangExitCode;
    }

    internal static bool YushangPrivateIpv4(string yushangText)
    {
        IPAddress yushangAddress;
        if (String.IsNullOrEmpty(yushangText) || yushangText.Length > 15 ||
            !IPAddress.TryParse(yushangText, out yushangAddress) || yushangAddress.AddressFamily != AddressFamily.InterNetwork ||
            !String.Equals(yushangText, yushangAddress.ToString(), StringComparison.Ordinal)) return false;
        byte[] yushangBytes = yushangAddress.GetAddressBytes();
        return yushangBytes[0] == 10 || (yushangBytes[0] == 172 && yushangBytes[1] >= 16 && yushangBytes[1] <= 31) ||
            (yushangBytes[0] == 192 && yushangBytes[1] == 168);
    }

    internal static YushangNotice YushangParse(JavaScriptSerializer yushangJson, string yushangLine)
    {
        try
        {
            IDictionary<string, object> yushangObject = yushangJson.Deserialize<Dictionary<string, object>>(yushangLine);
            object yushangValue;
            if (yushangObject != null && yushangObject.TryGetValue("state", out yushangValue))
            {
                string yushangState = yushangValue as string;
                if (yushangState == "stopping" || yushangState == "stopped") return new YushangNotice(yushangState);
                if (yushangState == "error" && yushangObject.TryGetValue("code", out yushangValue))
                {
                    string yushangCode = yushangValue as string;
                    switch (yushangCode)
                    {
                        case "port": case "locked": case "data": case "startup": case "runtime": case "command": case "busy":
                            return new YushangNotice(yushangState, yushangCode);
                    }
                }
                if (yushangState == "ready" || yushangState == "paused")
                {
                    object yushangPort, yushangLan, yushangAddresses;
                    if (yushangObject.TryGetValue("port", out yushangPort) && yushangPort is int && (int)yushangPort > 0 && (int)yushangPort <= 65535 &&
                        yushangObject.TryGetValue("lan", out yushangLan) && yushangLan is bool &&
                        yushangObject.TryGetValue("addresses", out yushangAddresses) && yushangAddresses is IList)
                    {
                        List<string> yushangPrivate = new List<string>();
                        foreach (object yushangItem in (IList)yushangAddresses)
                        {
                            string yushangAddress = yushangItem as string;
                            if (YushangPrivateIpv4(yushangAddress) && !yushangPrivate.Contains(yushangAddress))
                                yushangPrivate.Add(yushangAddress);
                        }
                        yushangPrivate.Sort(StringComparer.Ordinal);
                        return new YushangNotice(yushangState, null, (int)yushangPort, (bool)yushangLan, yushangPrivate.ToArray());
                    }
                }
            }
        }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        return new YushangNotice("error", "runtime");
    }
}

internal sealed class YushangChild
{
    private readonly Process yushangProcess;
    private readonly Stream yushangInput;
    private readonly ConcurrentQueue<YushangNotice> yushangNotices = new ConcurrentQueue<YushangNotice>();
    internal readonly bool YushangLan;

    private YushangChild(Process yushangProcess, bool yushangLan)
    {
        this.yushangProcess = yushangProcess;
        YushangLan = yushangLan;
        yushangInput = yushangProcess.StandardInput.BaseStream;
        StreamReader yushangOutput = yushangProcess.StandardOutput;
        Stream yushangError = yushangProcess.StandardError.BaseStream;
        Thread yushangErrorThread = new Thread(delegate() { YushangDrainError(yushangError); });
        yushangErrorThread.IsBackground = true;
        yushangErrorThread.Start();
        Thread yushangReader = new Thread(delegate() { YushangReceive(yushangOutput); });
        yushangReader.IsBackground = true;
        yushangReader.Start();
    }

    internal static YushangChild YushangLaunch(bool yushangLan, bool yushangVerify)
    {
        ProcessStartInfo yushangStart = new ProcessStartInfo();
        yushangStart.FileName = Path.Combine(YushangCollector.YushangDirectory, "runtime", "python.exe");
        string yushangHost = Path.Combine(YushangCollector.YushangDirectory, "host", "yushang_host.py");
        if (!File.Exists(yushangStart.FileName) || !File.Exists(yushangHost)) throw new FileNotFoundException();
        yushangStart.Arguments = "-I -B -S -X utf8 \"" + yushangHost + "\"" + (yushangVerify ? " --verify" : yushangLan ? " --lan" : "");
        yushangStart.WorkingDirectory = YushangCollector.YushangDirectory;
        yushangStart.UseShellExecute = false;
        yushangStart.CreateNoWindow = true;
        yushangStart.RedirectStandardInput = true;
        yushangStart.RedirectStandardOutput = true;
        yushangStart.RedirectStandardError = true;
        yushangStart.StandardOutputEncoding = new UTF8Encoding(false, true);
        Process yushangProcess = new Process();
        yushangProcess.StartInfo = yushangStart;
        try
        {
            if (!yushangProcess.Start()) throw new InvalidOperationException();
            return new YushangChild(yushangProcess, yushangLan && !yushangVerify);
        }
        catch (Exception)
        {
            try { yushangProcess.StandardInput.Close(); }
            catch (Exception) { }
            yushangProcess.Dispose();
            throw;
        }
    }

    private static void YushangDrainError(Stream yushangStream)
    {
        try
        {
            using (yushangStream)
            {
                byte[] yushangBuffer = new byte[2048];
                while (yushangStream.Read(yushangBuffer, 0, yushangBuffer.Length) != 0) { }
            }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
    }

    private void YushangReceive(StreamReader yushangOutput)
    {
        const int YushangLimit = 16384;
        try
        {
            using (yushangOutput)
            {
                JavaScriptSerializer yushangJson = new JavaScriptSerializer();
                yushangJson.MaxJsonLength = YushangLimit;
                yushangJson.RecursionLimit = 8;
                StringBuilder yushangLine = new StringBuilder();
                bool yushangOverlong = false;
                for (int yushangChar = yushangOutput.Read(); yushangChar != -1; yushangChar = yushangOutput.Read())
                {
                    if (yushangChar == '\n')
                    {
                        YushangNotice yushangNotice = yushangOverlong ? new YushangNotice("error", "runtime") : YushangNotice.YushangParse(yushangJson, yushangLine.ToString().TrimEnd('\r'));
                        yushangNotices.Enqueue(yushangNotice);
                        yushangLine.Length = 0;
                        yushangOverlong = false;
                    }
                    else if (yushangLine.Length < YushangLimit) yushangLine.Append((char)yushangChar);
                    else yushangOverlong = true;
                }
                if (yushangLine.Length != 0 || yushangOverlong) yushangNotices.Enqueue(new YushangNotice("error", "runtime"));
            }
        }
        catch (Exception) { yushangNotices.Enqueue(new YushangNotice("error", "runtime")); }
        // The exit record is queued after all stdout records and only after the OS process exits.
        try
        {
            yushangProcess.WaitForExit();
            yushangNotices.Enqueue(new YushangNotice("exit", yushangExitCode: yushangProcess.ExitCode));
        }
        catch (Exception) { }
    }

    internal bool YushangRead(out YushangNotice yushangNotice) { return yushangNotices.TryDequeue(out yushangNotice); }

    internal bool YushangSend(string yushangCommand)
    {
        if (yushangCommand != "pause" && yushangCommand != "resume" && yushangCommand != "status" && yushangCommand != "stop") return false;
        try
        {
            byte[] yushangBytes = Encoding.ASCII.GetBytes(yushangCommand + "\n");
            yushangInput.Write(yushangBytes, 0, yushangBytes.Length);
            yushangInput.Flush();
            return true;
        }
        catch (IOException) { return false; }
        catch (ObjectDisposedException) { return false; }
    }

    internal bool YushangAlive()
    {
        try { return !yushangProcess.HasExited; }
        catch (InvalidOperationException) { return false; }
    }

    internal void YushangCloseInput()
    {
        try { yushangInput.Dispose(); }
        catch (IOException) { }
    }

    internal void YushangWait(int yushangMilliseconds)
    {
        try { yushangProcess.WaitForExit(yushangMilliseconds); }
        catch (InvalidOperationException) { }
    }

    internal void YushangDispose()
    {
        YushangCloseInput();
        yushangProcess.Dispose();
    }
}

internal enum YushangPhase { YushangStopped, YushangStarting, YushangReady, YushangPaused, YushangStopping, YushangFailed }
internal enum YushangIntent { YushangNone, YushangStop, YushangRestart, YushangSwitch, YushangExit }

internal sealed class YushangTray : ApplicationContext
{
    private const string YushangPrefsPath = @"Software\Antitone\Collector";
    private const string YushangLanPreference = "yushang_allow_lan";
    private const string YushangRunPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string YushangRunName = "Antitone Collector";
    private static readonly string YushangRunValue = "\"" + YushangCollector.YushangExe + "\" --login";
    private readonly EventWaitHandle yushangActivation;
    private readonly System.Windows.Forms.Timer yushangTimer = new System.Windows.Forms.Timer();
    private readonly Stopwatch yushangClock = Stopwatch.StartNew();
    private readonly NotifyIcon yushangTray = new NotifyIcon();
    private readonly ContextMenuStrip yushangMenu = new ContextMenuStrip();
    private readonly Icon yushangIcon;
    private readonly ToolStripMenuItem yushangStatusItem, yushangAdminItem, yushangKeyItem, yushangCopyItem, yushangAddressesItem;
    private readonly ToolStripMenuItem yushangPauseItem, yushangServiceItem, yushangRestartItem, yushangLanItem, yushangLoginItem, yushangExitItem;
    private YushangChild yushangChild;
    private Form yushangStatusForm;
    private TextBox yushangStatusText;
    private YushangPhase yushangPhase;
    private YushangIntent yushangIntent;
    private string[] yushangAddresses = new string[0];
    private string yushangPending, yushangFatal, yushangIssue;
    private long yushangDeadline, yushangCommandDeadline;
    private bool yushangSavedLan, yushangSwitchLan, yushangRememberLan, yushangOpeningAdmin, yushangClosing;
    private bool yushangQueuedStart = true;

    internal YushangTray(EventWaitHandle yushangActivation, bool yushangLogin)
    {
        this.yushangActivation = yushangActivation;
        yushangSavedLan = YushangReadLan();
        yushangOpeningAdmin = !yushangLogin;
        yushangIcon = Icon.ExtractAssociatedIcon(YushangCollector.YushangExe);
        yushangTray.Icon = yushangIcon ?? SystemIcons.Application;
        yushangTray.ContextMenuStrip = yushangMenu;
        yushangTray.DoubleClick += delegate { YushangShowStatus(); };
        yushangStatusItem = YushangAdd("状态…", delegate { YushangShowStatus(); });
        yushangAdminItem = YushangAdd("打开管理后台", delegate { YushangOpenAdmin(false); });
        yushangKeyItem = YushangAdd("密钥管理", delegate { YushangOpenAdmin(true); });
        yushangCopyItem = YushangAdd("复制本机地址", delegate { if (YushangListening()) YushangCopy(YushangCollector.YushangOrigin); });
        yushangAddressesItem = YushangAdd("复制局域网地址", null);
        yushangMenu.Items.Add(new ToolStripSeparator());
        yushangPauseItem = YushangAdd("暂停采集", delegate { if (YushangListening()) YushangRequest(yushangPhase == YushangPhase.YushangPaused ? "resume" : "pause"); });
        yushangServiceItem = YushangAdd("启动服务", delegate { if (yushangChild == null) YushangStart(yushangSavedLan, false); else YushangStop(YushangIntent.YushangStop); });
        yushangRestartItem = YushangAdd("重启服务", delegate { YushangStop(YushangIntent.YushangRestart); });
        yushangMenu.Items.Add(new ToolStripSeparator());
        yushangLanItem = YushangAdd("允许可信局域网", delegate { YushangToggleLan(); });
        yushangLoginItem = YushangAdd("登录时自动启动", delegate { YushangToggleLogin(); });
        yushangExitItem = YushangAdd("安全退出", delegate { if (yushangChild == null) YushangExit(); else YushangStop(YushangIntent.YushangExit); });
        yushangMenu.Opening += delegate { YushangRefreshAddresses(); YushangRefreshLogin(); YushangRender(); };
        YushangRefreshLogin();
        YushangRender();
        yushangTray.Visible = true;
        yushangTimer.Interval = 125;
        yushangTimer.Tick += delegate { YushangTick(); };
        yushangTimer.Start();
    }

    private ToolStripMenuItem YushangAdd(string yushangText, EventHandler yushangClick)
    {
        ToolStripMenuItem yushangItem = new ToolStripMenuItem(yushangText);
        if (yushangClick != null) yushangItem.Click += yushangClick;
        yushangMenu.Items.Add(yushangItem);
        return yushangItem;
    }

    private void YushangTick()
    {
        if (yushangClosing) return;
        if (yushangQueuedStart)
        {
            yushangQueuedStart = false;
            if (yushangChild == null && yushangPhase == YushangPhase.YushangStopped) YushangStart(yushangSavedLan, false);
        }
        YushangChild yushangCurrent = yushangChild;
        YushangNotice yushangNotice;
        for (int yushangCount = 0; yushangCount < 128 && yushangCurrent != null &&
            ReferenceEquals(yushangCurrent, yushangChild) && yushangCurrent.YushangRead(out yushangNotice); yushangCount++)
        {
            YushangReceive(yushangCurrent, yushangNotice);
        }
        if (yushangClosing) return;
        long yushangNow = yushangClock.ElapsedMilliseconds;
        if (yushangPending != null && yushangNow >= yushangCommandDeadline)
        {
            yushangPending = null;
            yushangIssue = "暂未收到命令确认，请查看当前状态后再试。";
        }
        if (yushangDeadline != 0 && yushangNow >= yushangDeadline)
        {
            yushangDeadline = 0;
            yushangIssue = yushangPhase == YushangPhase.YushangStarting && yushangIntent == YushangIntent.YushangNone
                ? "服务仍未就绪。可等待，或停止本托盘启动的实例。" : "服务仍未退出；托盘将继续等待，不会强制结束或启动第二个实例。";
        }
        if (yushangOpeningAdmin && YushangListening())
        {
            yushangOpeningAdmin = false;
            YushangOpenAdmin(false);
        }
        if (yushangActivation.WaitOne(0)) YushangShowStatus();
        YushangRender();
    }

    private void YushangStart(bool yushangLan, bool yushangRemember)
    {
        if (yushangClosing || yushangChild != null) return;
        yushangQueuedStart = false;
        yushangIntent = YushangIntent.YushangNone;
        yushangFatal = yushangIssue = yushangPending = null;
        yushangAddresses = new string[0];
        yushangRememberLan = yushangRemember;
        yushangPhase = YushangPhase.YushangStarting;
        try
        {
            yushangChild = YushangChild.YushangLaunch(yushangLan, false);
            yushangDeadline = yushangClock.ElapsedMilliseconds + 30000;
        }
        catch (Exception)
        {
            yushangDeadline = 0;
            yushangRememberLan = false;
            yushangPhase = YushangPhase.YushangFailed;
            yushangFatal = "启动失败。请确认采集端安装完整，并检查是否被系统阻止。";
        }
        YushangRender();
    }

    private void YushangReceive(YushangChild yushangCurrent, YushangNotice yushangNotice)
    {
        switch (yushangNotice.YushangState)
        {
            case "exit":
                YushangExited(yushangCurrent, yushangNotice.YushangExitCode);
                return;
            case "error":
                YushangError(yushangNotice.YushangCode);
                return;
            case "stopping": case "stopped":
                yushangPhase = YushangPhase.YushangStopping;
                yushangPending = null;
                yushangRememberLan = false;
                yushangAddresses = new string[0];
                if (yushangDeadline == 0) yushangDeadline = yushangClock.ElapsedMilliseconds + 30000;
                return;
            case "ready": case "paused":
                if (yushangFatal != null || yushangPhase == YushangPhase.YushangStopping) return;
                if (yushangNotice.YushangPort != YushangCollector.YushangPort || yushangNotice.YushangLan != yushangCurrent.YushangLan)
                {
                    YushangError("runtime");
                    return;
                }
                yushangPhase = yushangNotice.YushangState == "ready" ? YushangPhase.YushangReady : YushangPhase.YushangPaused;
                yushangAddresses = yushangNotice.YushangAddresses;
                if (yushangIntent != YushangIntent.YushangNone) return;
                if (yushangPending == null || yushangPending == "status" ||
                    (yushangPending == "pause" && yushangPhase == YushangPhase.YushangPaused) ||
                    (yushangPending == "resume" && yushangPhase == YushangPhase.YushangReady)) yushangPending = null;
                yushangDeadline = 0;
                yushangIssue = null;
                if (yushangRememberLan)
                {
                    yushangRememberLan = false;
                    if (YushangSaveLan(yushangCurrent.YushangLan)) yushangSavedLan = yushangCurrent.YushangLan;
                    else yushangIssue = "新访问模式已启用，但未能记住设置；下次启动沿用上次保存的模式。";
                }
                return;
        }
    }

    private void YushangError(string yushangCode)
    {
        if (yushangCode == "busy" || yushangCode == "command")
        {
            // Only a rejected stop cancels a deferred restart, LAN change or quit.
            if (yushangPhase != YushangPhase.YushangStopping)
            {
                yushangIntent = YushangIntent.YushangNone;
                yushangDeadline = yushangPhase == YushangPhase.YushangStarting ? yushangClock.ElapsedMilliseconds + 30000 : 0;
            }
            yushangPending = null;
            yushangIssue = yushangCode == "busy" ? "服务正忙，暂未停止；请稍后重试。" : "服务未执行此命令；请查看状态后重试。";
            return;
        }
        if (yushangFatal != null) return;
        switch (yushangCode)
        {
            case "port": yushangFatal = "本机 8101 端口已被占用。托盘不会接管占用端口的程序。"; break;
            case "locked": yushangFatal = "采集目录正由另一实例使用。托盘不会接管该实例。"; break;
            case "data": yushangFatal = "采集数据目录不可用。请检查当前用户的目录权限和剩余空间。"; break;
            case "startup": yushangFatal = "采集服务启动失败。请检查安装后重试。"; break;
            default: yushangFatal = "采集服务异常，未确认其运行状态。"; break;
        }
        yushangPhase = YushangPhase.YushangFailed;
        yushangRememberLan = false;
        yushangPending = null;
        yushangAddresses = new string[0];
        yushangDeadline = 0;
    }

    private void YushangExited(YushangChild yushangCurrent, int yushangExitCode)
    {
        YushangIntent yushangAction = yushangIntent;
        bool yushangWasStopping = yushangPhase == YushangPhase.YushangStopping;
        yushangChild = null;
        yushangIntent = YushangIntent.YushangNone;
        yushangDeadline = 0;
        yushangPending = null;
        yushangAddresses = new string[0];
        yushangRememberLan = false;
        yushangCurrent.YushangDispose();
        if (yushangAction == YushangIntent.YushangExit) { YushangExit(); return; }
        if (yushangExitCode == 0 && yushangFatal == null && (yushangAction == YushangIntent.YushangSwitch || yushangAction == YushangIntent.YushangRestart))
        {
            YushangStart(yushangAction == YushangIntent.YushangSwitch ? yushangSwitchLan : yushangCurrent.YushangLan, yushangAction == YushangIntent.YushangSwitch);
            return;
        }
        if (yushangFatal == null && (yushangExitCode != 0 || (yushangAction == YushangIntent.YushangNone && !yushangWasStopping)))
            yushangFatal = "采集服务意外退出。可从托盘重新启动。";
        yushangPhase = yushangFatal == null ? YushangPhase.YushangStopped : YushangPhase.YushangFailed;
        yushangIssue = null;
    }

    private void YushangStop(YushangIntent yushangAction)
    {
        if (yushangChild == null || yushangIntent != YushangIntent.YushangNone || yushangPhase == YushangPhase.YushangStopping) return;
        // Avoid confusing a pause/status error with the acknowledgement of a stop.
        if (yushangPending != null) return;
        if (!yushangChild.YushangSend("stop"))
        {
            yushangIssue = "未能发送停止命令。托盘不会强制结束采集服务。";
            YushangRender();
            return;
        }
        yushangOpeningAdmin = false;
        yushangIntent = yushangAction;
        yushangDeadline = yushangClock.ElapsedMilliseconds + 30000;
        yushangIssue = null;
        YushangRender();
    }

    private void YushangRequest(string yushangCommand)
    {
        if (!YushangListening() || yushangPending != null) return;
        if (yushangChild.YushangSend(yushangCommand))
        {
            yushangPending = yushangCommand;
            yushangCommandDeadline = yushangClock.ElapsedMilliseconds + 4000;
            yushangIssue = null;
        }
        else yushangIssue = "未能向采集服务发送命令。";
        YushangRender();
    }

    private bool YushangListening()
    {
        return yushangChild != null && yushangChild.YushangAlive() && yushangIntent == YushangIntent.YushangNone &&
            (yushangPhase == YushangPhase.YushangReady || yushangPhase == YushangPhase.YushangPaused);
    }

    private void YushangToggleLan()
    {
        bool yushangNewLan = !(yushangChild == null ? yushangSavedLan : yushangChild.YushangLan);
        string yushangPrompt = yushangNewLan
            ? "只在你信任的私有局域网启用。HTTP 不加密，访问密钥和数据会明文传输。远程数据接口必须使用此采集端签发的 API Key，管理后台仍只在本机打开。请勿映射端口到公网。\r\n\r\n应用设置会重新启动采集服务。继续吗？"
            : "将只允许本机访问。采集服务重新启动时，局域网设备将断开。继续吗？";
        YushangChild yushangPrevious = yushangChild;
        if (MessageBox.Show(yushangPrompt, YushangCollector.YushangTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        if (yushangClosing || !ReferenceEquals(yushangPrevious, yushangChild)) return;
        if (yushangChild == null) YushangStart(yushangNewLan, true);
        else if (YushangListening())
        {
            yushangSwitchLan = yushangNewLan;
            YushangStop(YushangIntent.YushangSwitch);
        }
    }

    private void YushangRefreshAddresses()
    {
        while (yushangAddressesItem.DropDownItems.Count > 0)
        {
            ToolStripItem yushangOld = yushangAddressesItem.DropDownItems[0];
            yushangAddressesItem.DropDownItems.RemoveAt(0);
            yushangOld.Dispose();
        }
        if (YushangListening() && yushangChild.YushangLan)
        {
            foreach (string yushangAddress in yushangAddresses)
            {
                if (!YushangNotice.YushangPrivateIpv4(yushangAddress)) continue;
                string yushangChoice = yushangAddress;
                ToolStripMenuItem yushangItem = new ToolStripMenuItem(yushangChoice);
                yushangItem.Click += delegate
                {
                    if (YushangListening() && yushangChild.YushangLan && Array.IndexOf(yushangAddresses, yushangChoice) >= 0)
                        YushangCopy("http://" + yushangChoice + ":" + YushangCollector.YushangPort.ToString(CultureInfo.InvariantCulture));
                };
                yushangAddressesItem.DropDownItems.Add(yushangItem);
            }
        }
    }

    private void YushangOpenAdmin(bool yushangKeys)
    {
        if (!YushangListening()) return;
        try
        {
            ProcessStartInfo yushangBrowser = new ProcessStartInfo(YushangCollector.YushangOrigin + (yushangKeys ? "/admin#keys" : "/admin"));
            yushangBrowser.UseShellExecute = true;
            Process yushangOpened = Process.Start(yushangBrowser);
            if (yushangOpened != null) yushangOpened.Dispose();
        }
        catch (Exception) { yushangIssue = "未能打开默认浏览器。可以复制本机地址后，在浏览器打开 /admin。"; YushangRender(); }
    }

    private void YushangCopy(string yushangText)
    {
        try { Clipboard.SetText(yushangText); }
        catch (Exception) { yushangIssue = "剪贴板暂不可用，请重试。"; YushangRender(); }
    }

    private static bool YushangReadLan()
    {
        try
        {
            using (RegistryKey yushangKey = Registry.CurrentUser.OpenSubKey(YushangPrefsPath, false))
                return yushangKey != null && Object.Equals(yushangKey.GetValue(YushangLanPreference), 1);
        }
        catch (Exception) { return false; }
    }

    private static bool YushangSaveLan(bool yushangLan)
    {
        try
        {
            using (RegistryKey yushangKey = Registry.CurrentUser.CreateSubKey(YushangPrefsPath))
                yushangKey.SetValue(YushangLanPreference, yushangLan ? 1 : 0, RegistryValueKind.DWord);
            return true;
        }
        catch (Exception) { return false; }
    }

    private void YushangToggleLogin()
    {
        if (!yushangLoginItem.Checked && YushangRunValue.Length > 260)
        {
            yushangIssue = "安装路径过长，Windows 登录自启需要较短的安装路径。";
            YushangRender();
            return;
        }
        try
        {
            using (RegistryKey yushangKey = Registry.CurrentUser.OpenSubKey(YushangRunPath, true) ?? Registry.CurrentUser.CreateSubKey(YushangRunPath))
            {
                object yushangValue = yushangKey.GetValue(YushangRunName, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                if (String.Equals(yushangValue as string, YushangRunValue, StringComparison.OrdinalIgnoreCase))
                    yushangKey.DeleteValue(YushangRunName, false);
                else if (yushangValue == null && Array.FindIndex(yushangKey.GetValueNames(), yushangName => String.Equals(yushangName, YushangRunName, StringComparison.OrdinalIgnoreCase)) < 0)
                    yushangKey.SetValue(YushangRunName, YushangRunValue, RegistryValueKind.String);
                else
                {
                    yushangIssue = "已存在同名自启项；托盘没有覆盖或删除它。";
                    YushangRender();
                    return;
                }
            }
            yushangIssue = null;
        }
        catch (Exception) { yushangIssue = "未能更改登录自启设置。"; }
        YushangRefreshLogin();
        YushangRender();
    }

    private void YushangRefreshLogin()
    {
        yushangLoginItem.Checked = false;
        try
        {
            using (RegistryKey yushangKey = Registry.CurrentUser.OpenSubKey(YushangRunPath, false))
                if (yushangKey != null) yushangLoginItem.Checked = String.Equals(yushangKey.GetValue(YushangRunName, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string, YushangRunValue, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception) { }
    }

    private void YushangShowStatus()
    {
        if (yushangClosing) return;
        if (yushangStatusForm == null)
        {
            yushangStatusForm = new Form();
            yushangStatusForm.Text = YushangCollector.YushangTitle + " · 状态";
            yushangStatusForm.ClientSize = new Size(480, 210);
            yushangStatusForm.MinimumSize = new Size(370, 180);
            yushangStatusForm.StartPosition = FormStartPosition.CenterScreen;
            if (yushangIcon != null) yushangStatusForm.Icon = yushangIcon;
            yushangStatusText = new TextBox();
            yushangStatusText.Multiline = true;
            yushangStatusText.ReadOnly = true;
            yushangStatusText.ScrollBars = ScrollBars.Vertical;
            yushangStatusText.Dock = DockStyle.Fill;
            yushangStatusForm.Padding = new Padding(12);
            yushangStatusForm.Controls.Add(yushangStatusText);
            yushangStatusForm.FormClosed += delegate { yushangStatusForm = null; yushangStatusText = null; };
        }
        YushangRequest("status");
        YushangRender();
        if (yushangStatusForm.WindowState == FormWindowState.Minimized) yushangStatusForm.WindowState = FormWindowState.Normal;
        yushangStatusForm.Show();
        yushangStatusForm.Activate();
    }

    private void YushangRender()
    {
        if (yushangClosing) return;
        bool yushangListening = YushangListening();
        bool yushangCanStop = yushangChild != null && yushangIntent == YushangIntent.YushangNone &&
            yushangPhase != YushangPhase.YushangStopping && yushangPending == null;
        bool yushangActiveLan = yushangChild != null ? yushangChild.YushangLan : yushangSavedLan;
        string yushangStatusLabel;
        if (yushangIntent != YushangIntent.YushangNone || yushangPhase == YushangPhase.YushangStopping) yushangStatusLabel = "正在等待服务退出";
        else if (yushangPhase == YushangPhase.YushangStarting) yushangStatusLabel = "正在启动";
        else if (yushangPhase == YushangPhase.YushangReady) yushangStatusLabel = "采集中";
        else if (yushangPhase == YushangPhase.YushangPaused) yushangStatusLabel = "采集已暂停";
        else if (yushangPhase == YushangPhase.YushangFailed) yushangStatusLabel = "服务异常";
        else yushangStatusLabel = "服务已停止";

        string yushangTip = YushangCollector.YushangTitle + " · " + yushangStatusLabel;
        if (yushangTray.Text != yushangTip) yushangTray.Text = yushangTip;
        yushangStatusItem.Text = "状态：" + yushangStatusLabel + "…";
        yushangAdminItem.Enabled = yushangKeyItem.Enabled = yushangCopyItem.Enabled = yushangListening;
        yushangAddressesItem.Enabled = yushangListening && yushangActiveLan && yushangAddressesItem.DropDownItems.Count > 0;
        yushangPauseItem.Enabled = yushangListening && yushangPending == null;
        yushangPauseItem.Text = yushangPhase == YushangPhase.YushangPaused ? "恢复采集" : "暂停采集";
        yushangServiceItem.Enabled = yushangChild == null || yushangCanStop;
        yushangServiceItem.Text = yushangChild == null ? "启动服务" : "停止服务";
        yushangRestartItem.Enabled = yushangCanStop && yushangListening;
        yushangLanItem.Enabled = yushangChild == null || (yushangCanStop && yushangListening);
        yushangLanItem.Checked = yushangActiveLan;
        yushangExitItem.Enabled = yushangChild == null || yushangCanStop;
        if (yushangStatusText != null)
        {
            string yushangDetails = "状态：" + yushangStatusLabel + "\r\n";
            if (yushangListening)
            {
                yushangDetails += "本机地址：" + YushangCollector.YushangOrigin + "\r\n";
                yushangDetails += yushangActiveLan ? "访问范围：本机和可信局域网；远程 HTTP 不加密且须使用 API Key。\r\n" : "访问范围：仅本机。\r\n";
                if (yushangActiveLan && yushangAddresses.Length > 0) yushangDetails += "局域网 IPv4：" + String.Join("、", yushangAddresses) + "\r\n";
            }
            if (yushangFatal != null) yushangDetails += "\r\n" + yushangFatal;
            if (yushangIssue != null) yushangDetails += "\r\n" + yushangIssue;
            if (yushangStatusText.Text != yushangDetails) yushangStatusText.Text = yushangDetails;
        }
    }

    private void YushangExit()
    {
        yushangClosing = true;
        yushangTimer.Stop();
        yushangTray.Visible = false;
        if (yushangStatusForm != null) yushangStatusForm.Close();
        ExitThread();
    }

    protected override void Dispose(bool yushangDisposing)
    {
        if (yushangDisposing)
        {
            yushangClosing = true;
            yushangTimer.Stop();
            yushangTimer.Dispose();
            yushangTray.Visible = false;
            yushangTray.Dispose();
            yushangMenu.Dispose();
            if (yushangStatusForm != null) yushangStatusForm.Dispose();
            if (yushangIcon != null) yushangIcon.Dispose();
            if (yushangChild != null) yushangChild.YushangDispose();
        }
        base.Dispose(yushangDisposing);
    }
}
