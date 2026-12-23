<p align="center"><img src="docs/images/antitone.svg" width="64" height="64" alt="Antitone"></p>
<h1 align="center">Antitone · 财经情报雷达</h1>
<p align="center"><strong>把多家媒体的报道放回同一条时间线，看清哪一条才是新进展。</strong></p>
<p align="center"><a href="#choose">快速开始</a> · <a href="#screens">界面一览</a> · <a href="docs/使用指南.md">使用指南</a> · <a href="#develop">从源码运行</a> · <a href="https://antione.cc/">官网</a></p>

市场上出现三条消息：港口宣布分阶段复航，媒体转述了通告，随后第一艘货轮进港。对跟踪航运的人来说，真正改变判断的是最后一条：**计划开始执行了。**

Antitone 用原文链接去重，把符合条件的相关报道按发布时间放在一起。你可以对照不同来源，追踪一家公司的后续公告，再回到自选股和持仓，看看哪些变化值得继续盯。

**个人及企业内部自用免费，无需注册 Antitone 账号。** [查看许可](LICENSE.md)：对外托管、换牌分发或转售需先取得书面授权。 采集、阅读和基础事件归并不需要 AI。要用标注、市场简报或个人研究，再接入你选择的模型。

[▶ 观看完整原声演示 · 约 1 分钟](docs/media/Antitone-Full.mp4)　·　[官网六种视图](https://antione.cc/#features)

<sub>完整视频保留作者早期录屏和原声。片中账号与付费入口不适用于自托管版。若浏览器未直接播放，请下载 MP4 在本地观看。</sub>

<a id="choose"></a>

## 从哪里开始？

| 你手上有什么 | 下一步 |
| --- | --- |
| 只有这份源码，想先读到新闻 | [启动采集端](#collector)，用浏览器阅读。不用先装桌面。 |
| 已有采集端地址和访问密钥 | 打开 Antitone PULSE，[连接桌面](#connect)。无需在本机再运行采集端。 |
| 想自己部署，再从多台设备访问 | 在常开电脑或服务器运行[独立采集端](collector/README.md)，给每台设备单独创建密钥。 |
| 想为不同客户提供服务 | 使用本软件对外托管需事先取得书面授权，见[服务商指南](docs/服务商指南.md)。不要把个人只读密钥发给客户。 |

安装文件以 [GitHub Releases](https://github.com/xiazhi88/antitone/releases) 的实际附件为准。桌面按平台选择 macOS Apple Silicon 或 Windows x64；没有对应附件时可[自行构建](#develop)。桌面不内置采集端，也不需要安装 Python。独立采集端的首次安装包名为 `Antitone-collector.zip`，不要用升级专用的 `collector.zip` 首次安装。

<a id="collector"></a>

### 1. 在浏览器里读到第一条新闻

准备带 SQLite 和 SSL 的 **Python 3.10 或更高版本的 Python 3**。在源码根目录执行对应命令。以下示例只允许本机访问。

**macOS / Linux**

```sh
sh collector/start.sh --local-only
```

**Windows PowerShell**

```powershell
.\collector\start.bat --local-only
```

用独立安装包时，完整解压后进入该目录，运行 `sh start.sh --local-only` 或 `.\start.bat --local-only`。不加参数也能启动，默认允许可信私网 IPv4 访问数据接口，HTTP 会明文传输密钥。

1. 保持终端打开。在运行采集端的电脑上访问 [管理后台](http://127.0.0.1:8101/admin)。
2. 在 **数据 → 新闻时间线** 选一条报道，核对来源和发布时间。全新默认实例会尝试抓取[六个基础来源](collector/default-feeds.json)和[六个国内源](docs/国内来源.md)。这些来源默认允许向已授权客户提供，但客户服务不会自动开启。提供服务前请先核对各来源分发权限。实际入库取决于网络和原站。
3. 暂时没有新闻，先看 **数据 → 数据健康** 和 **采集 → 任务与日志**，区分「没有新增」与「抓取失败」。

关掉网页不会停止采集。要退出服务，在启动终端按 `Ctrl+C`。数据保存在当前用户的数据目录，参见[路径、参数与备份](collector/README.md)。

<a id="connect"></a>

### 2. 连接 Antitone PULSE

自建主服务和附加新闻服务都支持 HTTP、HTTPS，可直接填写域名或 IP。HTTP 会明文传输密钥和数据，公网推荐 HTTPS。跨网络部署请先配置[独立的数据入口](collector/README.md)，不要公开管理后台。

1. 在采集后台打开 **系统 → API Key → 新建 API Key**。为这台设备起名，先选「只读」。点「创建 Key」后立即复制，完整值只显示一次。
2. 在桌面打开 **设置 → 采集端 → 自建服务**。同机地址填 `http://127.0.0.1:8101`，不带 `/admin`、`/docs` 或 `/v1`。访问密钥填刚才创建的采集端 Key，**不是模型 Key**。
3. 点击 **保存并连接**，查看主界面的连接状态。已经保存过的连接可以点「测试连接」。

[查看创建密钥示例](docs/images/guide-03-api-key.webp) · [查看桌面设置](docs/images/yushang-settings.webp) · [跨设备访问与权限](collector/README.md)

<a id="read-news"></a>

### 3. 从报道追到事件

打开 **实时新闻流 → 最近采集**，点一条标题看来源与摘要，再切换到 **按事件**。同一事件下的报道按发布时间排列；没有归入事件的消息仍可在「最近采集」找到。雷达还会筛选时间、市场和行业，雷达空白不代表采集失败。

[查看最近采集示例](docs/images/guide-05-desktop-news.webp) · [安装后自查](docs/安装验收.md) · [详细操作指南](docs/使用指南.md)

<a id="screens"></a>

## 界面一览

点击图片查看完整窗口。新闻、行情、公司名称和持仓为演示数据，不代表实时市场或个人账户。

### Antitone PULSE · 桌面工作台

<table>
<tr>
<td width="50%" valign="top"><a href="docs/screens/desktop-radar.webp"><img src="docs/screens/desktop-radar.webp" width="100%" alt="情报雷达完整窗口，按市场分环、行业分区"></a><br><strong>情报雷达</strong> · 哪个市场、哪个行业正集中出现消息？</td>
<td width="50%" valign="top"><a href="docs/screens/desktop-loom.webp"><img src="docs/screens/desktop-loom.webp" width="100%" alt="叙事织机完整窗口，沿时间轴展开报道"></a><br><strong>叙事织机</strong> · 回看最近 72 小时，分清首条线索和后续进展。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screens/desktop-gravity.webp"><img src="docs/screens/desktop-gravity.webp" width="100%" alt="引力场完整窗口，显示虚构持仓与关联事件"></a><br><strong>引力场</strong> · 哪些持仓可能受到同一件事的影响？</td>
<td width="50%" valign="top"><a href="docs/screens/desktop-weather.webp"><img src="docs/screens/desktop-weather.webp" width="100%" alt="市场气象完整窗口，展示不同市场的情绪变化"></a><br><strong>市场气象</strong> · 对比不同市场的报道热度和情绪变化。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screens/desktop-kline.webp"><img src="docs/screens/desktop-kline.webp" width="100%" alt="自选股脉冲完整窗口，展示多只股票的 K 线"></a><br><strong>自选股脉冲</strong> · 在同一屏比较多只股票的走势。</td>
<td width="50%" valign="top"><a href="docs/screens/desktop-workbench.webp"><img src="docs/screens/desktop-workbench.webp" width="100%" alt="个股工作台完整窗口，展示报价、档案和报道"></a><br><strong>个股工作台</strong> · 对照公司资料、报价和近期报道。</td>
</tr>
</table>

### 独立采集端 · 浏览器后台

<table>
<tr>
<td width="50%" valign="top"><a href="docs/screens/collector-timeline.webp"><img src="docs/screens/collector-timeline.webp" width="100%" alt="新闻时间线完整窗口"></a><br><strong>新闻时间线</strong> · 按来源或关键词查原文、发布时间与标注。</td>
<td width="50%" valign="top"><a href="docs/screens/collector-statistics.webp"><img src="docs/screens/collector-statistics.webp" width="100%" alt="采集统计完整窗口"></a><br><strong>采集统计</strong> · 哪些来源持续带来新报道？</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screens/collector-sources.webp"><img src="docs/screens/collector-sources.webp" width="100%" alt="信息源管理完整窗口"></a><br><strong>信息源</strong> · 单独调整订阅地址、检查间隔和启用状态。</td>
<td width="50%" valign="top"><a href="docs/screens/collector-health.webp"><img src="docs/screens/collector-health.webp" width="100%" alt="数据健康完整窗口"></a><br><strong>数据健康</strong> · 分辨来源停更、请求失败和重复收录。</td>
</tr>
</table>

<a id="optional"></a>

## 按需开启

| 想解决的问题 | 在哪里设置 |
| --- | --- |
| 关注自己的信息源 | 采集后台 → 采集。可以添加 RSS、Atom 和支持映射的 JSON，或导入[社区示例](examples/reading-v1.json)。参阅[信息源包](docs/source-packs.md)与[国内来源](docs/国内来源.md)。 |
| 自动归类新闻、生成市场报告 | 后台 → [AI 配置](docs/采集端AI.md)和[早午晚报](docs/采集端早晚报.md)。同一实例每期生成一份市场报告，有权限的读者看到相同正文。 |
| 分析个股或撰写个人研报 | 桌面 → 设置 → AI 模型。桌面与采集端分别配置，不自动交换模型密钥。 |
| 盯价格、事件与组合风险 | 配置[预警](docs/预警.md)，再到桌面 → 设置 → [个人推送](docs/移动推送.md)，为企业微信、飞书、钉钉分别选订阅。 |
| 复盘收盘表现 | 打开「盘后战报」，核对交易日与可用样本。参阅[行情与财务](docs/行情接口.md)、[财经日历](docs/财经日历.md)。 |

**模型费用由所选服务商收取。** 新库的自动标注和历史回填默认开启；绑定有效模型后可能立即处理积压。建议先配置标注限额。公共简报需单独启用，不受标注日限额约束。只订阅或阅读已有公共稿，不会重新生成报告。

**信息源由你管理。** 独立采集端直接读取所选第三方来源，或由你选择的服务商提供数据。Antitone 不托管新闻、行情或来源清单。使用软件不代表取得第三方数据的转载或转售权。

**与官网通信的内置服务只有三项**：软件更新、服务商目录、体验改进计划。更新由已配置发布公钥的采集端检查；打开服务市场才请求目录；体验统计需服务开放且本人选择参加。普通阅读不依赖官网。详见[网络与隐私说明](docs/体验改进计划.md)。

<a id="faq"></a>

## 常见问题

**自托管是不是所有数据都不出电脑？** 不是。采集会访问所选来源，查询行情可能发送证券代码，模型服务会收到相关输入，机器人会收到你选定的内容。组合监控在桌面计算，不为个人推送向采集端同步仓位和金额。个人推送默认关闭，退出桌面或电脑休眠后停止投递。[隐私与体验](docs/体验改进计划.md)

**能同时连接多个采集端吗？** 可以。一个主服务负责新闻、行情、日历、公共简报和情报规则；最多再接五个只读新闻服务。每个服务使用自己的密钥。打开事件时，桌面会回到提供报道的服务取时间线。

**为什么连接返回 401？** 浏览器地址栏没有发送 `X-API-Key`。在桌面检查根地址、端口和完整密钥是否来自同一实例。管理台和 [API 手册](http://127.0.0.1:8101/docs) 仅限采集端本机访问，不要把管理端口直接开放到公网。

**需要自己管理用户吗？** 个人使用不需要。取得对外托管授权后，使用[服务商模式](docs/服务商接口.md)隔离客户权限。部署不会自动进入采集服务市场；申请展示请[联系作者](#author)。

<a id="develop"></a>

## 从源码运行桌面

准备 Node.js 24、pnpm 10.33.0、Rust/Cargo 和 [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/)。保留完整源码目录，在根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

`pnpm run dev` 只启动桌面。采集端需[另开终端运行](#collector)。仅使用浏览器管理采集端时，无需 Node.js 或 Rust。

[源码可见许可](LICENSE.md) · [构建与测试](docs/构建与发版.md) · [版本更新与备份](docs/版本更新.md) · [新闻分类规则](docs/新闻分类与后处理.md) · [第三方组件与字体](THIRD_PARTY_NOTICES.md)

<a id="author"></a>

## 作者与反馈

[**@xiazhi88**](https://github.com/xiazhi88) · [官网](https://antione.cc/) · [邮件](mailto:xiazhi888@hotmail.com) · 微信 `lmyc11223344` · QQ `912479431`

反馈问题时，请提供系统版本、复现步骤和脱敏后的提示。请勿公开密钥、机器人地址、持仓、数据库或完整日志。如果 Antitone 帮你更快地读懂了一条消息，欢迎点个 Star。

财经资讯、行情和模型分析仅供研究参考，不构成投资建议。请结合原始公告和数据时间独立判断。
