# RPG Maker 2000/2003 归档存储架构

本文定义归档文件进入 R2、D1、下载流和垃圾回收时必须保持的稳定边界。作品资料和 ArchiveVersion 关系见[游戏领域架构](./game-domain-architecture.md)，在线游玩本地安装见[EasyRPG 架构](./easyrpg-web-play-architecture.md)，Cloudflare 环境操作见[Workers 与 React Router 运行手册](./workers-development.md)。

认证、角色和授权只以[认证与权限基线](./authentication-authorization.md)为准；本文不复制 permission key 或端点清单。

软件安装包使用同一 bucket 的独立 `tools/artifacts/` 命名空间，保持原始字节，不进入游戏去重归档。开启共享播放器的游戏在普通下载 ZIP 中直接引用 Kai Windows EXE 的原始字节。上传、发布、撤回和清理由[资源与软件托管](./resources.md)管理；资源图标复用 blob，其引用纳入手动及定时 GC 保护。

## 1. 目标与非目标

目标：

- 相同内容只保存一次，并用 SHA-256 证明对象身份。
- 保留每个 ArchiveVersion 的完整路径、文件顺序、大小、CRC32 和来源映射。
- 上传、下载、在线游玩和 GC 共用同一套 canonical 对象。
- D1 可判断对象引用、状态和成本，但不复制完整文件目录。
- 任何缺失、损坏或不一致都显式失败，不静默降级为不完整归档。

非目标：

- 不把完整游戏 ZIP 当作 canonical 归档；源 ZIP 和上传暂存包不保存到 R2。热门下载可使用下述有界、可丢弃的 R2 ZIP 缓存。
- 不以文件名、R2 key、ETag 或数据库自增 ID 作为内容身份。
- 不让 D1 成为第二份 manifest。
- 不为网页在线游玩保存另一套 canonical 文件；过滤 ZIP 只作为响应流或可丢弃下载缓存存在。

## 2. Canonical 对象

```text
ArchiveVersion
  -> Manifest (一个不可变 JSON)
       -> Blob refs
       -> CorePack refs

R2
  blobs/sha256/...
  core-packs/sha256/...
  manifests/sha256/...

D1
  archive_versions
  blobs / core_packs
  archive_version_blob_refs
  archive_version_core_pack_refs
  import_jobs
  download_builds
```

### Blob

Blob 是按 SHA-256 寻址的单文件对象，主要承载图像、音频、视频、字体、运行时和其他可独立复用的内容。同一个 blob 可以在不同 ArchiveVersion 中以不同路径出现。

### CorePack

CorePack 是一个内容寻址的低压缩 ZIP，用于合并 RPG Maker 数据库、地图、string script、翻译文件和可选存档等大量小核心文件，减少下载重组时的 R2 Get。它是成本优化层，不是新的作品或版本边界。

CorePack 内 entry 仍保留 manifest 路径。修改任一 entry 会产生新的 pack hash；旧 pack 只有在所有 ArchiveVersion 都不再引用后才能清理。

### Manifest

Manifest 是 ArchiveVersion 文件清单的唯一事实来源。当前结构由 `lib/archive/manifest.ts` 的 `ArchiveManifest` 定义，至少包含：

- schema、作品摘要和归档元数据；
- 文件策略与打包器版本；
- 源文件、纳入文件和排除文件统计；
- core pack 的 hash、大小和 entry 数；
- 每个文件的规范化路径、排序键、可选原始路径字节、角色、SHA-256、CRC32、大小、mtime 和 storage mapping。

Manifest 自身按规范 JSON 字节计算 SHA-256。`archive_versions.manifest_sha256` 指向该内容，R2 key 由 hash 派生，不在 D1 另存可变路径。

### 附加区

Manifest 可选的 `extras` 保存仅用于普通下载的附赠文件，沿用文件条目结构及 Blob 存储，不进入 `files` 或 CorePack。附加区与主游戏路径不能冲突，不能覆盖共享 `Player.exe`。文档、网页及其配套文件、内嵌压缩包等按原始字节保存，不解析内嵌压缩包，也不提供网页执行入口；没有附赠内容的旧 manifest 保持原行为。

新建作品或为已有作品重新上传归档时，主游戏文件就绪后、最终提交前，在“取消上传”左侧显示带文件加号图标的“追加文件”。取消上传使用关闭图标。弹窗采用默认折叠的多级目录树，支持逐级及全部展开／折叠、文件路径搜索、目录批量勾选；搜索时目录勾选只作用于匹配文件，既有选择在折叠和搜索后保留。标题旁的说明提示介绍附加区用途。候选来自本次游戏根目录内未进入主游戏归档的源文件，包含白名单排除及素材清理排除文件，支持目录批量勾选。已进入主游戏的文件不重复收录；ZIP／7z 内游戏目录之外的发行文件也可按包内原路径勾选。弹窗确定只暂存选择和路径／大小到本地草稿，不读取内容摘要或发起上传；点击“确认作品资料”后才上传追加文件，重新确认 source manifest 并完成归档提交。刷新后保留选择，尚未上传的文件需要重新选择原始来源才能提交；已经上传的草稿对象继续复用，恢复草稿后必须再次确认作品资料，不沿用中断前的提交确认。处理追加文件期间禁止再次提交。

普通 ZIP 下载合并 `files` 与 `extras`；不附带播放器的普通下载使用 `download-no-player-v1`，同样保留附赠内容。已发布的 `web-play-v1`、`web-play-v2` 继续只使用主游戏文件清单，网页、Android 安装及 Kai 导入不下载附加区。各 profile 的 ZIP 长度、Range、ETag 和缓存分别计算。

Manifest 中原有源文件／纳入／排除统计继续描述主游戏处理结果；附赠大小和数量由 `extras` 推导。D1 的总文件数和下载体积包含附加区，安装投影不包含；附赠 Blob 一并参与对象校验、归档引用及 GC 保护，不新增对象表或可变附件表。

## 3. 对象键与身份

R2 key 只由 `lib/archive/object-keys.ts` 生成：

- `blobKey(sha256)`
- `corePackKey(sha256)`
- `manifestKey(manifestSha256)`

规则：

1. 接收上传时重新计算 SHA-256，不能信任 URL、header 或客户端声明。
2. SHA-256 决定内容身份和完整性；R2 ETag 仅用于确认已由服务器校验的对象版本是否变化，不替代首次内容校验。
3. 相同 hash 的重复上传是幂等操作；内容或长度不符必须拒绝。
4. D1 记录存在但 R2 对象缺失时标记不一致，不把它当作 existing 返回。
5. 下载和 commit 都从 hash 派生 key，业务代码不拼接 R2 路径。

## 4. 文件策略

文件纳入、角色分类、内容类型和 core pack 选择的唯一实现位于 `lib/archive/file-policy.ts`：

- `FILE_POLICY_VERSION`
- `classifyArchivePath`
- `normalizeArchivePath`
- `contentTypeForArchivePath`

策略只允许 RPG Maker 2000/2003 归档所需的数据库、地图、图像、音频、视频、字体、配置、文本、运行时和可选存档类型。截图目录、根目录临时截图、`null.txt`、分卷压缩包和不在白名单中的类型不能进入主游戏文件清单；可读取的源文件仍可通过附加区手动保留。

上传者在“追加文件”勾选的 `.lsd`、`Save.lgs` 和 `SaveNN.dyn`（槽号为 2 至 6 位数字）按原路径写入主清单 `files`，供普通下载与安装使用。追加阶段沿用 Blob 存储，历史 CorePack 存档也可读取。其他勾选文件写入 `extras`。

`.po` 翻译文件随游戏基础包（CorePack）收录，保留游戏根目录内的相对路径和文件夹层级，不作为公共库中的独立 blob；扩展名不区分大小写，也不参与未引用素材清理。

白名单是信任边界。修改规则时必须提升 `FILE_POLICY_VERSION`，扩展浏览器扫描和服务端 commit 校验，并用真实样本验证排除统计；不要在文档中复制扩展名清单。

浏览器哈希完成后固定进行[素材引用检查](./resource-cleanup.md)，清理标准素材目录中未引用的图片、音频和视频，包括 RTP、自定义及改名副本，分析不确定时保留。程序、核心数据、字体和文本不参与引用清理。排除记录随 manifest 和恢复草稿保存，source-ready 复用核心 ZIP 校验复核引用；要保留被排除内容，可在“追加文件”的“游戏中未引用的素材”区域勾选。该区域没有文件夹图标，默认折叠，按引擎标准素材目录收纳该目录下的排除项；上述存档文件单独收纳在默认折叠的“存档文件”区域，保留原路径；其他文档等排除项仍独立显示。

### 原位更新后的网页版本

普通 ZIP 的新下载链接携带当前整份清单的摘要。网页 ZIP、ETag、文件索引、普通下载的在线缓存读取和浏览器安装使用归档编号范围内的网页内容版本。未经原位修改的归档沿用原有键、安装目录和网页下载地址。

原位修改 `archive_versions.manifest_sha256` 时，数据库记录前后清单。首次读取时服务器校验 R2 清单身份，按现有排序和网页过滤规则比较文件路径、内容摘要、大小、CRC32 及 ZIP 实际记录时间，比较结果记入 D1。仅更换发行附件、共享播放器或外层目录可继承上一网页版本。游戏文件变化或旧清单缺失时使用新标识。ZIP builder、下载 profile 和本地安装器格式各自保留现有版本边界。可见性每次重新检查，对外清单摘要仍指向当前归档，游戏存档继续归属作品。网页元数据接口通过 `installation=revision` 使用稳定的安装键；旧客户端按原协议取得整份清单对应的安装键。网页元数据接口按清单摘要复用已验证的 EasyRPG 配置。归档可见性仍逐次检查；缓存命中时不探测 R2，首次读取配置或安装过程中需要清单正文时才校验对象。

### 共享 Kai 播放器

上传文件选择区默认开启共享播放器，只剔除根目录 `Player.exe`（忽略大小写）。`archiveVersion.sharedPlayer` 保存被剔除文件的 `{path,size}`，没有匹配文件时省略；`files` 只描述实际归档文件。D1 的 `uses_shared_player` 是提交时生成的下载投影，不保存播放器文件行或固定版本。旧 manifest 和旧归档沿用完整原文件行为，不批量修改历史引用。

普通下载解析固定 slug `easyrpg-kai`、stable、windows-x64 的当前推荐 EXE，以 307 跳转至带 `player=<artifactId>` 的固定下载地址。该地址允许继续读取已被新推荐取代但仍公开、已发布、ready 的原包；撤回或隐藏会停止新请求。ETag、内部 ZIP 缓存键包含播放器 SHA-256；每次读取缓存前核对作品、归档和播放器的发布资格。资格仍有效时，即使播放器源对象暂时不可读，也可返回该摘要对应的已缓存 ZIP 字节。包含共享播放器的响应和浮动入口均不提供浏览器长期缓存，完整 ZIP 仍可使用 Worker 内部缓存。没有版本参数且没有 If-Range 的 Range 请求返回 409，避免跨推荐版本拼接。

ZIP 中补入游戏目录下的 `Player.exe`，时间戳固定，字节直接流自工具对象。CRC32 在新 EXE 上传确认时由服务器流式计算并保存；历史包缺少 CRC32 时只读计算，按 SHA-256 缓存结果，不在公开下载过程中写工具记录。浮动入口在推荐暂停时返回错误，选择的播放器必须为 EXE。重组需要读取播放器正文时核对 R2 对象的大小和摘要，源对象缺失或校验失败会终止下载。下载大小和 R2 读取估算包含补入文件；归档存储统计仍只计算实际保存的游戏文件。

`web-play-v2` 过滤 ZIP 不补入共享播放器及附加区，Android Kai 导入也使用此 profile，其文件列表、哈希和 ZIP 大小均从过滤结果产生。已有归档无需重写即可使用过滤导入，既有已保存的完整归档下载地址继续保持原内容。

### 路径与编码

- 路径统一为相对路径和 `/` 分隔，不允许盘符、绝对路径、空段或 `..` 越界。
- 逻辑冲突比较使用规范化排序键；原始路径显示或重建需要时保存 `pathBytesB64`。
- Windows 保留名、大小写冲突和 Unicode 规范化冲突必须在 commit 前拒绝或明确报告。
- 文件名只存在于 manifest 和本地安装索引，不写入 blob key 或 D1 对象表。

## 5. 上传流程

```text
文件分支：选择文件夹、ZIP 或 7z
  -> 浏览器 Worker 枚举路径、应用文件策略并计算 hash
  -> 生成 core pack
  -> 创建绑定上传者的 import job；已有作品的新版本同时绑定目标 Work
  -> job-scoped preflight 并只上传 missing 对象
  -> 服务端确认 source ready
  -> 写入不含原始游戏文件的 IndexedDB 恢复草稿

资料分支：填写作品资料
  -> 确认资料；进入 commit 前可以撤回

source ready + metadata confirmed
  -> 上传资料图片并生成最终 manifest
  -> 条件更新取得 committing 提交权
  -> commit 校验对象、manifest 和元数据
  -> 原子创建或更新 Work，创建 ArchiveVersion 和引用
```

普通用户只在当前上传页看到任务进度，不提供跨页面任务管理器。source ready 后的草稿可以在同一浏览器、同一账号下跨刷新或浏览器重启恢复；草稿保存路径/hash 描述、core pack 引用、统计，以及持续自动保存的表单原值和资料图片，不保存原始游戏文件。未确认、不完整的资料也会保存；恢复后必须重新确认资料才会提交。浏览器锁保证同一草稿只由一个标签页接管。source ready 前的中断、跨设备接力和长期任务历史不在恢复范围内，服务端陈旧任务在 24 小时后过期。

文件夹上传要求所选目录直属 `RPG_RT.lmt`。ZIP 和 7z 以唯一的 `RPG_RT.lmt` 所在目录为游戏根目录。新嵌套归档在 `archiveVersion.gameRoot` 保存包内目录，主清单使用游戏相对路径，附加清单使用发行相对路径。普通下载恢复完整路径，游戏目录内勾选的存档以游戏相对路径进入安装，目录外的存档仅随普通下载提供。旧归档和已准备的旧草稿继续使用原有布局。7z 使用上传 Worker 内的 `7z-wasm` 解压，支持普通及固实压缩，暂不接受加密或分卷文件；内存不足时提示先解压后选择文件夹。标题、封面预读复用同一批文件，避免再次解压。7z 的 manifest / D1 来源标记为 `browser_7z`，下载仍按既有流程重组为 ZIP。

`7z-wasm` 固定为 1.2.0，其 [源码及构建方法](https://github.com/use-strict/7z-wasm#building)由上游提供；随站点发布的许可见 `/licenses/7z-wasm/License.txt` 和 `/licenses/7z-wasm/unRarLicense.txt`。

### Preflight

- 必须绑定当前用户拥有的 active import job。
- 只把 D1 状态有效且 R2 对象存在的 hash 视为 existing。
- 返回缺失对象及必要的上传统计，不接受客户端用 preflight 绕过实际 PUT 校验。

### 对象上传

创建导入任务只提交一次，避免在创建响应丢失时分配第二个任务。素材、附件、资料图片和 Core Pack 按内容标识 PUT，同一对象重试复用已读取的字节。仅网络中断、408、429 和服务端 5xx 可额外重试三次。任务确认取消或失败后，中止在途 PUT 并停止调度重试。取消未获确认时仍以服务器任务状态为准。

- blob PUT 校验 hash、长度、owned job 和 preflight 预期。
- core pack PUT 校验外层 hash、ZIP 结构、entry 清单、解压大小和文件数。
- 上传成功后更新 D1 对象状态与 import job 统计；并发相同 hash 必须得到一致结果。
- 单次对象请求可以做有限的瞬时重试；任务进入 `failed` 后必须重新开始，新任务仍可命中已经写入的内容寻址对象。

### Commit

Commit 是发布引用的唯一边界：

1. 重新解析并验证 manifest schema、文件策略、路径、hash、CRC32 和 storage mapping。
2. 确认所有引用对象在 D1 与 R2 中可用。
3. 校验 Work 目标、上传者权限和 ArchiveVersion 元数据。
4. 在同一 D1 batch 中写入 Work 变更、ArchiveVersion、对象引用和 import job 结果。
5. 只有 commit 成功后，新归档才进入可管理的领域模型；失败不得留下半成品引用。

核心校验集中在 `app/.server/db/archive-commit.ts`，客户端生成结果不构成信任依据。

CorePack 校验按实际解压字节增长 entry 缓冲，不按未验证的声明长度巨额预分配；解压时增量计算 CRC32，并在每个输入块完成后等待 SHA-256 校验，避免保留整包的解压副本。isolate 内最多保留 16 个包、合计 20,000 条已验证 entry 元数据，估算大小上限 4 MiB；只有 pack hash、完整 entry 声明、R2 HEAD 大小及 ETag 一致时复用。需要素材引用复核时仍读取并扫描实际内容，不复用上一次扫描结论。

## 6. 下载重组

公开下载由 `worker/archive-download.mjs` 处理：

```text
published Work + published current ArchiveVersion
  -> 检查 Workers Cache，再检查热门变体的有界 R2 缓存
  -> 未命中时读取 manifest
  -> 对缺失的分段查找小文件聚合块
  -> 按需打开未命中的 blob/core pack 对象
  -> 按 manifest 顺序输出 ZIP local header 和文件字节
  -> 写入中央目录
  -> 返回流式 ZIP
```

要求：

- 只允许完整 published 引用链；回收站、purged、processing 或 hidden 对象不能下载。
- 输出顺序由 manifest 固定，相同输入和 builder 版本产生稳定 cache key。
- ZIP 使用 STORE；local header 写入明确 CRC32、compressed size 和 uncompressed size，不依赖 data descriptor。
- 冷 ZIP 生成与部署共用 30,000 次子请求额度，其中 64 次预留给 manifest／播放器元数据、缓存、D1 和异常记录。打开正文或输出 ZIP 头之前，按本次入选的每个 blob／播放器条目及不同 core pack 计算读取上界；不以去重 blob 数或预计字节缓存命中代替。超额返回 503／`download_requires_range`，提示缩小请求范围。HEAD、缓存命中和只包含 ZIP 头／目录的 Range 不受整包正文读取量限制。配置生成器保留环境的其他 limits 字段并固定 `subrequests=30000`，部署前再次核对；直接本地部署也必须显式配置该额度。
- 预取窗口包含正在消费的条目，最多保留 6 个打开或待消费的对象；应用层窗口覆盖整个正文消费周期，避免未消费响应积压，异常或取消时须取消剩余预取响应。这不同于平台“等待响应头的并发连接”计数。2026-09-22 同一大游戏的 4/5/6 冷 ZIP 缓存串行实测中，6 的两轮完整下载最快且均校验通过；该结果不代表多用户高负载验收。
- 布局生成时按实际入选文件统计 blob 复用次数，单次读取不超过 32 KiB 时直接消费字节，大文件保留流式读取。仅重复小 blob 可在当前请求缓存字节（单项不超过 2 MiB，总量不超过 64 MiB）；已有条目的复用不再受新增缓存预算影响。不能改变输出顺序；完整 ZIP 只可进入下述有界派生缓存。
- ZIP 小块和头部追加在 64 KiB 输出缓冲内同步完成，只有实际刷新或写出时等待背压，避免纯内存追加创建异步链；完整输出块直接写出。首个 ZIP 头仍在等待文件正文前发出。
- Range 映射到 ZIP 内各文件的偏移与长度，blob 和共享播放器直接使用 R2 范围读取；只涉及 ZIP 头部或中央目录时不读取文件正文。核心包仍读取压缩包，但只解压本次区间涉及的条目。同一 builder 的字节顺序、CRC、长度和 ETag 不变。
- 排序结果和本地头／中央目录偏移按内容版本、profile、播放器 hash 和 builder 复用；每个 bucket 的 isolate 缓存最多 16 份布局，估算元数据上限 8 MiB。命中布局后的 Range 用二分查找定位，再处理相交条目；冷请求仍需构建布局。缓存仅持有不可变元数据，R2 流、读取 Promise 和正文缓存均属于当前请求，公开状态检查仍逐次执行。
- Workers Cache/CDN 和 R2 热缓存均为可丢弃派生缓存；`download_builds` 只记录 cache key 和观测数据，不拥有文件内容。
- R2 热缓存接收预计生成至少需要 128 次 R2 GET 的变体首个输出，或累计完整、Range、已中断输出至少两次的变体。按 ZIP 的 16 MiB 边界分段，只缓存实际请求的字节，不为续传生成额外整包。256 个固定槽位 `download-cache/v4/slots/[00-ff].zip` 总上限 4 GiB；变体 key 的 SHA-256 与段序号共同决定槽位。key 仍包含版本、manifest、packer、ZIP builder、profile 和播放器摘要。完整归档超过 256 MiB 也可分段复用。
- 热缓存命中前仍校验作品、版本及播放器资格。首次遇到缺段即停止提前检查，之后按输出进度逐段检查。全命中时仍核对所有目标段，按对象 ETag 作条件范围 GET，复核摘要、ZIP 总长和区间；缺失或竞争失效的段从原始对象生成。完整请求可组合已缓存段与新生成段；跨段 Range、HEAD 整包长度、If-Range、ETag、CRC 和 ZIP 字节合同不变。分段操作及边界重读纳入子请求预检。共享的请求内 blob/core-pack 缓存继续避免重复源读取。
- `X-Download-Cache-Tier` 区分 `workers`、单对象 `r2` 与 `r2-segments`。分段响应头的 HIT 表示规划时全部覆盖；成功统计按实际送出的缓存字节计算，覆盖竞争后回源不会记成全命中。部分复用计入 `cached_bytes_served`，不冒充完整命中。
- 热缓存从上传时起 7 天内有效，不因命中续期。下载仅读写 v4 槽位。定时 GC 仍识别 v1/v2/v3/v4 固定槽位，按同一宽限期回收过期对象。回退到仅支持 v4 成品段的版本时，旧代码会把未带 `cacheDigest` 的聚合块视为未命中。作品下架后立即拒绝读取其缓存。
- ZIP 写入端直接向客户端与一个缓存写入端输出，按较慢一端施加背压。R2 分段与 Workers Cache 互斥。缓存写失败后继续向客户端输出，取消时中止未完成的流。每个完整段独立提交，客户端取消时终止当前源流和未完成 PUT，先前已完成的段保留。槽位竞争保护和失败回退不影响原始对象。
- 构建失败必须记录错误并中止响应，不能跳过缺失 entry 生成“可下载”的残缺 ZIP。
- 缓存包装后的公开响应仍通过 `FixedLengthStream` 返回，保留真实 `Content-Length` 与欠长／超长检查；包装流按客户端和缓存的背压推进，异常和客户端取消继续传播至源流及缓存写入。
- MISS/BYPASS 在 ZIP 输出流完整关闭后记录成功；HIT 同样等缓存正文流完成后记录。完整 ZIP 和 Range 分段请求分别累计；分段只累计其实际响应长度。输出字节只包含完成的服务端输出，不包含中断前的部分，也不证明客户端已将文件落盘或安装。客户端取消会传播至当前生成和缓存流，已提交段可供后续请求复用。
- `0020_download_observability.sql` 启用后的连接中断／取消与服务端错误分开累计。`Network connection lost.` 只能证明传输中断，不能直接认定为用户主动取消；后续成功保留最后一次异常的原因、时间与耗时，另外记录最后成功时间。控制台只将当前已发布版本最近请求中的已分类服务端错误列为告警，旧版本、历史未分类异常与连接中断单列。
- 历史 `download_count`、`failure_count` 保留；缺失的 Range、错误原因和完成字节不能从最后状态推算，分类计数从迁移后开始，旧值减去新分类计数即历史未分类。迁移只为旧记录能够确定的最后异常／成功回填时间，不把一条最后错误扩展为全部历史失败的原因。
- R2 GET 按当前请求实际发起的调用计数，包括 manifest、必要的播放器 CRC 读取、正文读取及失败请求的预取；不含 R2 HEAD 或缓存命中读取。不再以整个归档的估算读取数代替 Range 的实测值。布局缓存仍按原 bucket 复用，只将读取计数留在当前请求。缓存节省读取仍是整包缓存输出次数乘布局估算，不计分段命中，不作为实测节省量。

### 6.1 小文件聚合与 ZIP 记录复用

- 普通包复用已检查的条目和 UTF-8 路径长度计算网页包内的文件偏移，网页顺序仍按原排序键确定。Range 只为相交的本地记录寻找可复用正文。
- 布局的实例内缓存仍限 8 MiB。对象形式超过预算时，仅在区间请求中尝试把不可变元数据每 128 条压成一页。超出预算就不保存。重新读取时，按本地记录和中央目录两组偏移选择相交页。整包读取恢复全部页，原始偏移和尾记录保持不变。布局不写入 R2。
- 无 profile 的普通 GET 遇到起点对齐且长度恰好为 4 MiB 的闭区间，先查原 16 MiB 槽，未覆盖再按 4 MiB 序号查找 `00–bf` 中的一个槽。小段不覆盖有效期内的大段或完整包。其他范围、网页安装和 HEAD 沿用原规则，整包仍按 16 MiB 边界处理。新旧对象共用原有 256 个槽和清理策略。
- 输出流关闭后，逐条生成 ZIP 的循环停止预取。失败日志中的 `generatedZipBytes` 是重组路径产生的字节，包含仍在写缓冲区的内容。`pendingOpens` 是退出时未消费的预取条目数。`r2GetCount` 统计已发起的 R2 GET。它们都不能证明客户端实际收到了多少字节。

- 仍先检查身份、发布状态和指定播放器，完整成品与已覆盖的 ZIP 分段优先。未命中时，普通下载、不带播放器下载和 `web-play-v2` 可以共用同一 manifest 的小文件。旧版 `web-play-v1` 保留原有文件筛选。附加区、播放器与 Core Pack 不参加聚合。
- 按主游戏中的文件顺序，将 1 字节至 32 KiB 的 Blob 对应的 ZIP 本地头与正文紧凑排列，单块最多 4 MiB，按普通下载的目录前缀生成本地头。索引直接从已校验的 manifest 派生。路径相同且相邻的 STORE 记录可整段输出，单次最多写 256 KiB。目标路径不同时仅复用正文。中央目录按目标布局生成。
- 聚合沿用热缓存准入。块至少有 32 条，且本次涉及至少 8 条。小于 256 KiB 的 Range 跳过聚合，其余 Range 可按相交记录区间读取块。为每个候选块预留一次 GET 和一次 PUT，不占原始对象回退所需的子请求预算。未命中只收集本次已经需要的正文，必须收齐连续完整的记录才能写入，断流不会发布残块。每个请求沿 ZIP 顺序处理一个活动块。
- 聚合块与成品段共用 v4 的 256 个槽位。聚合只竞争 `c0–ff` 这 64 个槽位，最多占用 256 MiB，整体仍不超过 4 GiB。放置按 manifest 摘要低位和块序号计算，身份由 `small-v1`、ZIP builder、完整 manifest 摘要和序号确定。改变分组或记录布局时须升级块格式标识。聚合不写本次 ZIP 输出涉及的槽位，不替换一分钟内写入的对象。成品段避让一小时内的聚合块，满七天按原有 GC 清理。
- 未命中、过期、槽位冲突或读取失败时使用原有网页缓存和源文件路径。块内实际复用的输出字节计入 `cached_bytes_served`，按需重建的头部和中央目录不计入。块查找计入实际 R2 GET。下载 URL、强 ETag、ZIP builder、原始 Blob 与 manifest 均保持不变。

本地 CPU 对照和验证边界见[下载引擎基准](./download-engine-benchmark.md)。

## 7. 在线游玩

在线游玩、Android 安装和 Kai 导入通过 `profile=web-play-v2` 获取主游戏 ZIP，服务端排除根目录 `Player.exe`，不合并附加区。网页与本站 Android 本地安装仍按各自既有安装策略跳过不需写入的文件。普通下载合并附加区；不附带播放器时使用 `download-no-player-v1`。各响应使用不同的 cache key 和 ETag，`Content-Length` 与 Range 均按各自的 ZIP 计算；旧 `web-play-v1` 保留原过滤语义。普通 ZIP 冷读时按本次请求涉及的文件正文区间，尝试从同一归档及 builder 的 `web-play-v2` 边缘或 R2 分段缓存读取。共享区间按窗口合并读取，缺失区间从原对象读取。ZIP 头、中央目录和偏移按最终发行路径生成。

浏览器顺序解析 ZIP，把可运行文件写入 OPFS pack，并在完成后丢弃 ZIP；不新增 Web Play canonical 文件副本，R2 热缓存遵循上述统一容量和期限。`download_builds` 仍只记录各自的缓存和观测数据。过滤响应按实际入选文件引用的 blob/core pack 估算 R2 GET 数。

本地安装的版本键、IndexedDB 状态、OPFS pack、Worker 本地播放器、重试和存档策略由[EasyRPG 在线游玩架构](./easyrpg-web-play-architecture.md)定义。存储层只保证下载 ZIP 与 manifest 可验证且字节稳定。

## 8. 删除与垃圾回收

删除分为领域删除和对象清理：

1. ArchiveVersion 先进入 `deleted`，停止公开下载和游玩。
2. 宽限期内可以 restore；current 删除后由领域服务选择合法替代项。
3. purge 移除 ArchiveVersion 的 manifest 与引用，并记录 `purged_at`。
4. 只有引用计数为零且超过宽限期的 blob/core pack 才能进入 GC 候选。
5. sweep 使用 `active -> purging -> purged` 状态转换；R2 删除失败恢复为 active 并报告。

GC 实现位于 `app/.server/storage/admin-storage-checks.ts` 和 `worker/archive-gc.mjs`。最终 sweep 必须有权限、显式确认、固定批次上限和审计；dry-run 不得产生删除副作用。

超过 24 小时无活动的 processing 归档由定时 GC 处理：先失效上传任务，再在同一 D1 batch 中以 `purged_at` 锁定归档、将 blob/core pack 的 `first_seen_archive_version_id` 转移给其他引用归档（没有其他引用时置空），并解除对象引用。D1 成功后才删除独占 manifest；归档记录保留到 R2 删除成功，失败时下轮直接重试，不重新等待 24 小时。最后删除归档记录及没有其他归档或外部链接的 processing 作品。共享对象仍按全局引用和原有宽限期回收。

两种 sweep 共用 `gc-candidates.ts`：每类对象先按 SHA 索引取最多 `10 × limitPerType` 条活动记录，再检查宽限期和全部引用，最多清理 `limitPerType` 条。`archive_gc_cursors` 保存下一轮起点，清理完成后以条件更新推进；达到清理上限时只推进至最后选中的对象，避免遗漏后续候选。扫到末尾后下一次从头开始，较早位置新解除的引用及删除失败对象在后续巡检再次检查。对象较多时一次完整巡检可能跨多次调用，不再保证一轮找到所有可清理对象。

`candidateScanCount` 和 `scanCompleted` 表达本轮候选窗口大小和是否到达末尾；原有 `scannedCount` 继续表示进入清理阶段的候选数。保留删除前的原子引用复核及失败恢复。预览统计仍为只读全量统计，并使用反向引用索引；它不推进游标。

### 手动最终清理：扫描 → 确认 → 自动分批

维护页的最终清理使用独立于定时巡检游标的、归属当前管理员的任务快照：

1. 选择保留天数后，数据库先按任务创建时间、保留天数和全局引用筛出可清理的回收站版本及 blob/core pack，再按 ID/SHA 游标每次返回最多 15 条候选；仍在使用或未到期的对象不占用页面扫描批次。manifest 仅从本次选中的回收站版本分页检查并去重。数据库仍需检索全局记录和引用，但无需由页面按全局记录逐批推进，也不列举整个 R2 桶。扫描不改变归档、引用或 R2 对象，只保存任务进度。
2. 预览分别显示归档逻辑文件/字节，以及逐个 HEAD 核对后的去重 R2 对象数/实际字节。共享对象不重复累计，已不存在的对象单独列出；HEAD 失败时不能把不完整结果作为确认范围。
3. 扫描完成后，核对固定范围并输入 `SWEEP`，确认永久删除。扫描超过 24 小时须取消后重扫。确认后不会追加新候选，也不能修改保留天数。
4. 页面自动调用小批清理直至本次快照完成，显示已处理、已删、跳过与失败数量。已删字节按确认快照中对应对象的 HEAD 大小累计，不能当作 R2 账单变化；对象可能同时由既有定时任务回收。暂停只阻止下一批，不能撤销已发出的操作；刷新或重新进入维护页可读取已保存的任务，须点击继续。页面关闭时不会继续发起新批次。
5. 删除前再次核对对象身份、R2 版本、引用及归档状态。扫描后恢复、增加引用或发生变化的项保留；普通 R2/D1 错误保留失败项和安全预留，重试不重复累计已成功项。

`POST /api/admin/gc/sweep` 的任务 actions 为 `start`、`scan`、`status`、`confirm`、`run`、`retry`、`cancel`，每一步沿用 `storage.gc.sweep`、同源校验和任务所有者校验。旧的无 action 单轮接口保留兼容，仍需 `confirm=SWEEP`；交互界面不再使用该单轮模式。审计记录任务 ID、确认范围及每批累计结果。

任务和 manifest 删除使用不可抢占的执行锁。一般异常会释放执行权并保留安全预留；如果 Worker 被硬终止、导致执行锁无法释放，界面会明确提示管理员核查。不能仅凭时间超时自动清锁或重开对象，否则延迟返回的 R2 删除可能误伤后来重新上传的对象。确认旧执行已结束前，不要手动改 `purging`、预留记录或锁。

任务仅涵盖原有回收站归档与 canonical blob/core pack/manifest；不把论坛图片、软件包或整桶未知文件加入清理。定时保留天数及清理触发策略不变。manifest 的共享删除预留同时保护手动与定时路径，失败由持久重试记录保留，不将可能已删除的归档重新开放恢复。

禁止根据“某个目录看起来不用了”直接删除 R2 prefix，也禁止只查单个 ArchiveVersion 就判断共享对象无引用。

## 9. 安全与版权

- 上传、preflight、commit 和对象 PUT 都绑定当前用户及 owned import job。
- 文件类型白名单不等于内容安全；ZIP、路径、hash、大小和计数仍需独立验证。
- `.exe`、`.dll` 等运行时可以为离线归档保留，但在线游玩下载和本地安装会跳过不需要的运行时文件。
- 来源属于 ArchiveVersion 元数据；系统不因技术上可去重就推断内容可分发。
- 作品下载和在线游玩入口只读取完整 published 引用链；通用图片直链按下一条规则读取。
- 通用图片 SHA 直链不查询 D1 active/public：先读取已验证图片的 Cache API 缓存，冷请求读取 R2 并嗅探实际文件头。对象存在且格式有效即可读取，包括未发布图片；对象清理后已有缓存仍可在过期或淘汰前返回。图片格式校验、实际 MIME、nosniff 和论坛独立权限链路继续生效。
- 高成本操作必须有数量、大小或批次上限，并留下可查询的失败状态。

## 10. 必须保持的不变量

- 内容身份只有 SHA-256。
- 文件路径只由 manifest 持有。
- D1 只保存对象引用，不保存完整文件行副本。
- R2 中的 ZIP 下载副本只能是有界、可丢弃的热缓存，不承担 canonical 归档职责。
- Work 表示作品，ArchiveVersion 表示不可变文件快照。
- 发布后的 manifest 不原地修改；修正通过新 ArchiveVersion 完成。
- 对象只有在全局零引用且满足宽限期时才能清理。
- 未知文件策略、未知 manifest schema 或缺失对象一律失败。

## 11. 验证

测试分层遵循根目录 `AGENTS.md`。敏捷阶段只运行与改动相关的静态检查或稳定契约：

- 类型、静态架构或安全规则变化运行 `npm run check`
- 独立数据约束或 HTTP 契约变化运行 `npm test`

预生产或发布前运行 `npm run verify:preprod`；其中 `npm run test:flow` 在隔离状态中串行验证上传、preflight、commit、manifest/R2、原生 ZIP、GC 和 OPFS 安装。远端 sweep 只在明确授权时运行，不属于测试流程。

## 12. 参考

- Cloudflare R2: https://developers.cloudflare.com/r2/
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- ZIP APPNOTE: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
- Web Crypto `SubtleCrypto.digest`: https://developer.mozilla.org/docs/Web/API/SubtleCrypto/digest
