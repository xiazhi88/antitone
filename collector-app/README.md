# Antitone Collector · 独立采集应用

这是独立于 [Antitone PULSE](../README.md) 的采集应用。**用户无需安装 Python 或打开终端**。如果已经有可用的主服务地址和访问密钥，只安装桌面端即可。图形版为内部验收候选，未做平台发行签名和苹果公证。内置运行环境的再分发审核完成前不要对外分发。

## 安装与使用

| 平台 | 使用方法 |
| --- | --- |
| Apple Silicon，macOS 13 及以上 | 打开采集端 DMG，把 **Antitone Collector** 拖到「应用程序」，推出映像，再双击启动。点屏幕上方菜单栏的采集图标查看状态。 |
| Windows 10/11 x64，.NET Framework 4.8 及以上 | 运行采集端 EXE 安装向导。默认安装到当前用户的 `%LOCALAPPDATA%\Programs\Antitone Collector`，从开始菜单启动。右击系统托盘图标操作，双击查看状态。 |
| Linux、服务器或需要自定义端口 | 继续使用[独立脚本版](../collector/README.md)，需要 Python 3.10+、SSL 和 SQLite。不要同时启动图形版和脚本版操作同一数据库。 |

1. 正常手动启动后，浏览器打开 [采集后台](http://127.0.0.1:8101/admin)。关闭网页不会停止服务。全新默认实例自动启用六个基础源和六个国内源，并预选「允许向客户提供」。这不会开启客户服务或创建客户。已有实例保留原选择，可在「采集 → 国内源」点「启用并共享全部国内源」，或在「信息源」页对基础源执行同样操作。只为自己采集，直接点对应行的「启用采集」。请先核对来源分发权限。可在后台添加自己的来源，或导入本地信息源包。
2. 从菜单进入「管理访问密钥」或「密钥管理」，为桌面签发单独的只读密钥并妥善保管。桌面「设置 → 采集端」填写 `http://127.0.0.1:8101` 和该密钥，不要填带 `/admin` 的地址或模型密钥。
3. **跨设备使用**：在运行采集端的电脑上选择「可信局域网」，服务会安全重启；复制菜单中与另一台设备在同一私网的地址。只有数据接口接受符合条件的私网请求，仍须访问密钥。HTTP 明文传输，仅在可信网络开启。应用不会替你修改防火墙。管理后台仅限本机。
4. **启动与退出**：登录自启默认关闭，须在菜单中主动选择。Mac 可能需在系统设置批准登录项。暂停和恢复只影响新闻采集与相关调度，并不会停止所有模型或报告任务；临时暂停不等于下次启动仍暂停。完全停止请选「停止服务」或「安全退出」。有任务尚未结束时，稍后再试。

## 数据与兼容

- 应用沿用同版本脚本版的默认数据目录：Mac `~/Library/Application Support/Antitone Collector`；Windows `%LOCALAPPDATA%\Antitone Collector`。它与软件安装目录是两处不同的位置。更换应用前先退出旧实例并完整备份；不要删除原库。已有模型或推送配置可能继续按原设置运行。
- 遇到 8101 端口占用、数据库锁冲突、未完成升级或不兼容的旧启动参数，应用会停止启动而不接管其他程序。对自定义数据库、端口或独立服务商启动方式，请使用原脚本及参数，不自动迁移。
- 本构建不内置官方信息源服务，不因安装而开启付费模型或推送。原公共后台、数据密钥及各类业务权限仍由采集端管理。应用没有接管脚本版的自动软件升级流程。

## 构建说明（维护者）

从仓库根目录使用新的空工作区。构建机需 Python 3.10+；应用包自带选定的运行时。准备 `yushang_stage.py` 固定版本的原始归档，构建脚本检查 SHA-256。禁止导入真实实例、密钥、用户配置或旧包备份。

- macOS：取 [Python Build Standalone 20261215](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215) 的 `cpython-3.14.11+20261215-aarch64-apple-darwin-install_only_stripped.tar.gz`。需 Xcode 工具链、Swift、hdiutil。`sh collector-app/macos/yushang-app.sh "$ARCHIVES" "$WORK/stage"`，再执行 `python3 -IBS collector-app/macos/yushang-dmg.py "$WORK/stage/Antitone Collector.app" "$WORK/image"`。`ARCHIVES` 和 `WORK` 指向已存在的绝对路径，stage 和 image 必须不存在。制作过程使用本机临时签名，验证 DMG 只读挂载和自检后推出。
- Windows：取 [CPython 3.14.11](https://www.python.org/downloads/release/python-31411/) 的 `python-3.14.11-embed-amd64.zip`、[tzdata 2026.6](https://pypi.org/project/tzdata/2026.6/) 的 `tzdata-2026.6-py2.py3-none-any.whl`。仅取所需纽约时区数据和声明，不安装 wheel。需 Windows x64、.NET Framework 4.8 编译器及 NSIS 3.11，执行 `./collector-app/windows/yushang-build.ps1 -YushangArchiveDir $Archives -YushangNewBuild $Build -YushangMakeNSIS $Maker`。目录参数用绝对路径；`$Build` 必须不存在。安装包配套生成逐项文件清单；卸载不递归清空用户目录。
- 验收：两个原生入口的 `--verify-app` 模式只在独立临时目录、回环临时端口验证实际子进程和管道操作，不注册登录项、不开浏览器、不加载用户实例。`test_yushang_host.py` 接受一个打包后的资源根目录（Mac 的 `Contents/Resources` 或 Windows 的 `app`），需要用自带解释器的 `-IBS -X utf8` 选项执行。Windows 构建机可用安装程序 `/S /VERIFYCOLLECTOR` 只提取到同级全新 `collector-check` 并做逐文件验证；此路径不执行系统安装。无界面自检不能代替干净设备安装、菜单点击、权限与登录自启的人工验收。
