# 配置采集端 AI：标注、回填与费用

[使用指南](使用指南.md) · [项目首页](../README.md)

只读新闻可以跳过本页。要自动标注，**先设用量上限，再绑定模型**。该上限按标注等请求的次数计算，不是金额，也不限制公共简报。桌面端的个人模型在桌面「设置 → AI 模型」单独配置。

新安装默认持续标注新报道，并自动补齐历史缺口。未配置模型和密钥时只排队，不产生模型请求；普通采集、新闻与事件查询不需要模型。标注只使用你在本机管理台配置的模型，不使用官方托管模型。Python 3.10+，仅用标准库。

## 首次配置和升级

1. 打开「AI 配置 → 模型 → 运行设置」。新库默认自动标注和自动回填，不设置本机每日次数或发起间隔。需要控制用量，可先改每日上限，或取消自动回填。
2. 「新增模型」填写地址、模型 ID 和密钥，在「任务分配 → 新闻标注」选定模型并保存。此前若只有模型没有绑定，不会自行选取。历史补标默认跟随新闻标注，也可独立分配。**绑定有效模型或给已绑定的模型补密钥可能立即批量发送积压报道并产生费用**。停止采集与暂停标注互相独立。
3. 「标注任务」查看已覆盖、缺口、补标排队和待重试。「AI 日志」核实请求去向和失败原因。新闻、事件和标注结果保存在本机。
4. 旧库升级保留原开关、限额、间隔、并发、提示词和历史结果；新增的自动回填默认不追溯开启。要采用新版参数，点击「使用推荐值」，已有模型另选「同时将已有模型并发统一调到 8」，检查后再保存。不修改旧库原有的模型分配。

## 内置标注规则

默认标注协议为 v3。`collector/yushang_annotation_v3.json` 包含单篇报道指令、`process_news` 参数定义和相应分类码。分类表随采集端提供；提示词编辑器中的版本号只表示本机修改历史，不是模型输出协议版本。

- 新库直接使用内置指令。旧库仅在唯一版本仍是未编辑的旧默认时追加一个版本；已保存的用户指令、队列原版本、旧标注结果均不覆盖。可从提示词编辑窗载入默认草稿后手动发布。
- 指令包含 `process_news` 时走 v3，按每次一条发送 `id=1`、标题（至多 500 字）、订阅摘要（至多 4000 字）与可用的来源发布时间；没有服务器的额外正文、行情快照。指令和新闻数据分开。`process_news` 只定义返回数据，不执行外部操作。支持 Chat、Responses、vLLM 的函数调用，要求模型支持工具；不支持时不会自动追加另一笔请求。省去 `process_news` 的自定义提示词沿用简版 JSON。官方 DeepSeek Flash / V4 Pro 的 Chat 请求关闭思考模式以兼容强制工具调用。
- 接受唯一匹配的 `items` 结果；保留重要度理由、情绪、相关性、事件、分类、地区、题材与传导等细节。没有完整年月日证据或为发布当天时，不采信推断的 `event_date`。A 股筛选只纳入主体标的的纯六位代码，不把出具观点的券商挂为主体。v3 数据在新闻中另列为 `ai_annotation`，原始标题、时间、来源与确定的事件归属不被模型改写。旧接口返回的简版标注仍能读取。
- 标注需要发送更多字段，实际消耗以服务商为准。若收到截断错误，可在运行设置里调整最大输出。模型返回只是分析，不等于确认事实。

## 配置与数据流

- 在 **AI 配置 → 模型库** 新增模型后，可拉取该网关的 `/models` 列表，或用固定样例测试所选模型。拉取不携带新闻，连接测试不会使用实际报道或草稿；选择模型、保存配置本身不会发起测试或自动分配给任务；若给已绑定的模型补上密钥，排队任务可能随即执行。模型停用后仍可显式拉取列表或测试，但不用于后台任务。
- 地址支持 HTTPS（校验证书）和字面回环 IP / `localhost` 的 HTTP；明文 `localhost` 固定连接 `127.0.0.1`。建议填写 `https://api.example.com/v1` 这样的 API 基础地址；无路径时使用 `/v1`。不接受内嵌账号密码、查询参数或片段；不继承系统/环境代理，不跟随 3xx。
- 模型库和旧版默认连接分开判断，页面上的端口对应当前实例。「本实例未配置」不代表其他实例也没有密钥；「仅本次」只在内存中保留；「系统已保存」指当前系统账户可加载；「系统密钥暂不可读」时不会用其他连接代替。密钥存在只表示本机有凭据，不表示服务商一定接受。
- 支持系统凭据库时，可在输入密钥后勾选「保存到系统，下次启动自动加载」，由 macOS 钥匙串或 Windows 凭据管理器保管。**同一数据库路径、模型配置和网关地址**才能恢复，换库、迁移或旧版仅内存密钥需要重新填写。重启自动加载可能立即恢复已启用的付费任务；如果只想采新闻，不要配置密钥，或先暂停标注并检查手动队列。系统权限不可用时，按提示解锁或选择仅本次。无系统支持的平台不回退到明文文件。
- 编辑同一网关时留空保留；清除密钥需要明确操作。模型库更换地址必须提供不同的新密钥；旧版默认连接换地址时不继承，已发请求不转发到新地址。SQLite 只存随机引用，不含密钥。备份不能代替凭据库，也不能用来跨实例搬运密钥。
- 实际标注只向选定模型发送标题、订阅摘要、可用的发布时间、标注规则和模型参数，不下载全文。模型输出按固定结构校验；模型判断不等于新闻事实或投资建议。

| 协议 | 生成请求 | 说明 |
|---|---|---|
| `openai_chat` | `POST /chat/completions` | `messages`、`max_tokens`；旧默认连接使用此协议 |
| `openai_responses` | `POST /responses` | `instructions`、`input`、`max_output_tokens`；发送 `store:false`，不传部分 Responses 模型不支持的 `temperature` |
| `vllm_chat` | `POST /chat/completions` | 仅此协议增加 `chat_template_kwargs.enable_thinking:false` |

## 优先级和并发

例如将新闻标注设为「优先级」，顺序排成 A、B。A 的并发为 2，B 为 1；总并发设为 3，发起间隔设为 0。在额度足够、模型都可用、前两次请求仍在执行时，第 3 条交给 B。A 一空出来，下一条优先交给 A。历史补标可以另排顺序，但共享模型并发、总并发与每日预算。

| 策略 | 如何选择模型 |
|---|---|
| `priority` | 按 `model_ids` 从前往后，选择第一个可用且有空位的模型。全部繁忙则等待。 |
| `single` | 仅使用第一项，即使它繁忙、停用或缺密钥也不会换模型。 |
| `round_robin` | 从上次选择的下一项开始，跳过不可用或已满的模型。两项任务各自记录位置。 |

只要有排队任务，补上密钥、调整分配、提高并发或解除间隔就可能立即产生调用费用。模型并发按模型配置 ID 计，旧版默认连接受总并发约束。调低上限只约束后续派发，不会撤回已发送的请求。没有模型级并发字段的早期旧库迁移时保留串行。

## 工作分配

- `annotation` 用于新增报道自动标注和未入队报道的单条标注；`backfill` 用于按来源或条数补标历史报道。已入队的报道重试保留原任务类型，提示词更新到当前发布版本。
- 开启自动回填时，历史补标未指定模型则继承新闻标注的有序模型和策略，轮询位置分开记录；关闭时空绑定沿用旧版默认连接。任一明确分配缺密钥、停用或需重新确认时不改投。移除或修改模型地址、协议、模型 ID 后重新确认分配再发。
- 启动、重新开启及运行期间每隔 30 分钟分段核查历史记录。每段最多扫描 128 条，不是回填总量上限；排队、已成功、主动取消、需人工处理的任务不重复提交。停用期间入库的新闻在重新开启自动回填后纳入检查。手动单条优先；新报道和历史同时可用时，连续派发 7 条新任务后给历史留一个机会。没有新消息时历史可用满并发。
- 旧版无结果的孤立报道、结果缺失的已完成任务、可明确识别的旧自动任务暂时性 HTTP 失败会纳入核查。自动回填开启时，自动任务遇 HTTP 408、429、500、502、503、504，最多在 30 秒、120 秒、600 秒后重试 3 次；每次仍计入预算。短期故障时仅暂缓受影响的模型，正常时没有全局间隔。超时、断电中断等无法确认是否已计费的请求、权限和格式问题不无限重投。
- 提示词用 `{{title}}` 和 `{{summary}}` 插入标题和摘要；报道数据会一并传给模型。固定系统指令和输出结构独立于自定义提示词。保存有效修改会生成新版本，任务入队时绑定当时的版本，失败重试用当前版本。
- 关闭自动标注时停止新增扫描并暂停自动任务和批量处理；显式单条和手动重试仍可执行。只关闭自动回填则暂停自动补缺及自动重试，新报道仍继续。已发出的请求不撤回。
- 「取消待处理任务」只取消当下已入队未发出的任务，不会停掉扫描。手动批量可重提取消的报道；需要补失败的历史时，勾选「包含失败任务」，按补标路线重新发起，可能重复计费，默认不勾选。已有结果始终跳过。
- 每日预算是**调用次数**，不是金额或 Token。模型列表、连接测试、样例试跑、自动标注、手动处理、回填和重试共用 `global_limit`、各自模型的 `concurrency`、`daily_limit` 与 `interval_seconds`，每次调用预记 1 次（失败不退）。按 UTC 自然日统计，零点重置；重启不会重置计数。后台超限保持排队，显式请求立即返回中文提示。
- [公共简报](采集端早晚报.md)与新闻标注的输出不同：研究阶段的工具请求仍用 JSON，正式稿由提示词驱动，直接保存模型返回的中文 Markdown 原文，不要求 JSON 或固定章节、引用编号、数字语序，不做正文校验、内容审稿、自动纠错或程序保底。提示词要求不罗列证据、不发出交易指令；读者自行判断事实准确性。后台保留本次全部输入新闻，不做逐段引用；客户读取仍检查全部输入新闻的授权。上述差异不改变新闻标注的结构校验。
- 公共简报的研究、成稿和超时重试均计入今日总调用，但不受上述本地日上限约束，也不占用该上限。升级当日仅能从保留的明细识别旧简报调用，已滚出明细的旧调用仍保守计入原额度。简报生成期间模型超时最多额外重试 5 次，可能重复计费。API 余额或可用额度不足时直接失败。
- **AI 调用明细**保留最近 200 次调用的时间、任务、实际模型、协议、结果、耗时、服务商回报的输入/输出 Token 和处理条数。不存请求内容、密钥或供应商错误正文；未报告的 Token 为 `null`，不是零。样例试跑的输入、输出和未发布提示词不写库。

| 参数 | 默认 | 范围 |
|---|---:|---:|
| `temperature` | 0.2 | 0–1 |
| `max_tokens` | 8192 | 0 表示不传上限，或 256–1048576；单次实际输出仍受上游和客户端响应字节保护限制 |
| `interval_seconds` | 0 | 0 不限间隔，或 1–3600 秒整数 |
| `global_limit` | 16 | 总并发，1 至 `scheduler.concurrency_max` |
| `concurrency` | 8 | 单模型并发，1 至 `scheduler.concurrency_max` |
| `daily_limit` | 0 | 0 不限次数，或 1–2147483647 次整数 |

## 本机管理 API

`GET /admin/api/ai` 保留 `enabled`、`base_url`、`model`、`has_key`、`temperature`、`max_tokens`、`interval_seconds`、`daily_limit`、`prompt`、`default_prompt`、`version`、`history`、`pending`、`failed`、`done`、`today_calls`、`jobs`，并新增：

- `auto_backfill`：自动补历史开关。`coverage`：`total`（当前新闻数）、`annotated`（有标注结果）、`missing`（无结果，含未扫、排队、失败、取消）、`backfill_pending`（历史补标等待及在途）、`retrying`（退避中的待重试）。
- `scheduler`：`defaults` 与 `daily_limit_max`、`max_tokens_max`、`backfill_max`、`can_retry_failed` 由管理台直接使用；`global_limit`、`active`（占用）、`concurrency_max`、`strategies`（可用策略）及 `interval_min`。旧服务没有此字段，不能据此假设支持并发。
- `models`：模型项的 `id,name,base_url,model,protocol,timeout,has_key,enabled,concurrency,active`。`active` 是该模型当前占用，包含显式测试。
- `bindings`：`annotation`、`backfill` 各含 `model_ids`（有序字符串数组）与 `strategy`；目的地改变或移除时，受影响任务另含 `needs_confirmation:true`。
- `logs`：`at,task,model,protocol,status,elapsed_ms,input_tokens,output_tokens,count`，模型库请求另含 `model_name`（发起当时的配置名称），失败时另含 `error`。`status` 为 `running`、`success` 或 `failed`；`count` 是该次请求的报道或样例数，连接测试与列表为 0。

历史返回最近 50 个版本（`version,at,prompt`）；任务返回最近 50 条（`id,title,status,at,version,task`，另按状态提供 `error` 或 `result`）；计数为全库，`pending` 包含 `running`。

`scheduler.vault`：`macos` / `windows` / `memory`。`models[].key_storage` 和 `models[].has_key` 只对应本模型。顶层 `key_storage`、`has_key` 只对应旧版默认连接。状态为 `missing` / `session` / `saved` / `unavailable`。`/admin/api/state` 的 `ai.has_key` 汇总当前实例任一可读密钥，`ai.legacy_has_key` 仅旧默认。

`model.save` 和 `settings` 可提交布尔值 `remember_key`：`true` 保存到系统；`false` 转为仅本次；省略时新密钥默认仅本次，已保存的同地址凭据保留原方式。`clear_key:true` 移除关联，不与新密钥同时传递。命令行不要传密钥。

用 `POST /admin/api/ai` 提交 JSON；路由由本机管理层检查同源和 `X-Antitone-CSRF`。不要把管理台暴露到公网。

| `action` | 请求字段 | 成功返回 |
|---|---|---|
| `settings` | 旧版默认连接、`enabled`、`auto_backfill`、`global_limit` 和预算参数，`apply_model_concurrency:true` 可显式重设已有模型并发，另可选 `api_key`、`clear_key` | `{ok,has_key}` |
| `model.save` | `name,base_url,model,protocol,timeout,enabled,concurrency`；更新时带 `id`，可选 `api_key` 或 `clear_key`。超时 1–120 秒（整数），模型名可暂留空以拉取列表 | `{ok,id,model}`（`model` 为脱敏的配置对象） |
| `model.remove` | 模型 `id` | `{ok}` |
| `model.list` | 模型 `id` | `{models:[字符串]}` |
| `model.test` | 模型 `id` | `{ok,elapsed_ms}` |
| `binding` | `task`、有序 `model_ids`、`strategy` | `{ok}` |
| `prompt` | `prompt`、当前 `version` | `{ok,version}` |
| `test` | `title`、可空 `summary`、`prompt`；使用当前 `annotation` 分配，试跑不推进后台轮询位置 | `{result}` |
| `queue` | `id`（报道 ID，用于显式单条入队） | `{ok,id,queued}` |
| `retry` | `id`（须为失败任务的报道 ID） | `{ok,id,queued}` |
| `backfill` | `limit`（1–10000），可选 `include_failed`（布尔值，默认 false）、`source`（来源名称，区分大小写、不做模糊匹配） | `{ok,queued}` |
| `cancel` | 无 | `{ok,canceled}`（取消条数） |

`result` 有 `importance`（整数 1–5）、`sentiment`（数值 -1 至 1）、`summary`、`tickers`（六位数字字符串数组，保留前导零）、`sectors`、`keywords`（默认为 `[]`）。模型给出置信度时同时输出 `confidence` 和 `direction_confidence`（同一个 0–1 数值，供展示和现有预警兼容）；缺失时不猜测、不补零。标注结果存储在 `yushang_ai_results(news_id,result,version,at)`，成功提交后调用 `on_result(news_id, result)` 交给新闻展示和预警。

## 使用模拟模型测试

```sh
PYTHONPATH=collector python3 -B -m unittest -v test_yushang_flow test_yushang_pool test_yushang_admin
```

专项测试只使用系统临时目录中的 SQLite 和操作系统分配端口的 `127.0.0.1` 假模型，不连接已有采集实例、真实模型或用户库。
