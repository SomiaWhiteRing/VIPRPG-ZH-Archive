# 正式部署与数据维护

本项目由一人维护。负责人在 GitHub 手动选择 `target=production` 并运行 workflow 即确认本次正式发布，检查通过后直接部署，无需再点击 `Review deployments`；不要求第二位审核人、强制 PR 或禁止直接推送 main。main 推送继续自动发布预生产。

## 环境与授权

正式目标为 `https://viprpg.org`，预生产为 `https://staging.viprpg.org`。[环境总表](./staging-deployment.md#环境地址与配置来源)区分目标地址、本地配置和 CI 配置；域名写入配置不代表已上线。

正式代码发布、回滚、资源绑定／secret／路由变更，以及 Codex 经 D1、R2、DO、后台或 API 发起的数据写入，都需负责人对具体目标和操作范围明确确认。先准备代码、检查结果、资源身份、SQL／对象清单、影响和回退方案，再确认执行。一次确认可覆盖完整批次；范围或候选变化才重新确认。会话、token、管理员身份或命令确认参数均不代替用户授权。

网站注册、上传、编辑、审核等正常业务继续按现有权限运行；已批准部署中的定时 GC、评论图片清理、浏览量合并重试无需每次人工确认。手动触发正式清理、修改其宽限期／上限或批量处理数据仍需确认。只读检查按实际副作用判断，不把写审计／修复结果的操作当作纯读取。

## 公开图片与页面快照

主站和预生产各有一个 `<站点 Worker 名>-public-images`，只接管对应站点的 `/api/media/blobs/*`。发布命令先部署图片服务，再为站点绑定 `PUBLIC_IMAGE_CACHE`，最后激活图片路由。只有 D1 中已发布、状态为 active 且通过图片格式检查的对象可以进入独立 CDN 缓存。其余请求通过服务绑定交给原站点鉴权。GC 在删除原对象前按 `image-<哈希>` 清除图片服务的缓存。手工撤销已发布图片时也应先阻止回填并清除对应标签。回滚到没有图片清除绑定的旧版主站前，先撤下该环境的专用图片路由。

图片服务的部署配置由 `scripts/app.mjs` 单独生成，包含 [Images 绑定](https://developers.cloudflare.com/images/optimization/binding/) `IMAGES`。卡片的 `?card=384-v1` 与原图分开缓存，共用原图清除标签。仅对至少 100,000 字节的公开作品封面尝试最大宽度 384 的 WebP，跳过 GIF、动画和 BMP。转换失败或结果不更小时返回原图。主站直连及私有图仍走原处理，不新增 R2 对象。发布前核对目标账号的 [图片变换用量与套餐](https://developers.cloudflare.com/images/pricing/)，并在预生产验证原件、变体、HEAD、私有图以及标签清除。回退前端可直接恢复原图 URL。

发布前应用 `0077_site_read_and_community_indexes.sql`。这次迁移缩小重复游玩的版本影响范围，为回放统计、封面引用和评论与吐槽历史建立索引。统计查询显式使用其中的回放索引，须先完成迁移。旧代码可以读取已升级的库，回退代码时不回写旧迁移。如需恢复旧的全局失效规则或撤销索引，须先确认运行中的版本不再依赖这些索引，再使用后续增量迁移。

公开文档快照存放在对应私有归档桶的 `public-html/v1/`。匿名规范 URL 先检查当前公开范围、D1 数据版本和页面引用的计数，再按 R2 ETag 读取成功 HTML。作品目录、角色和首页论坛数据的版本在业务写入事务中更新。构建、语言或依赖变化后，同页并发访问由 `PublicReadModels` 合并生成。响应的 `Server-Timing` 用 `HIT`、`MISS` 和 `COALESCED` 标记命中、生成与等待同次生成。带会话的访问使用原动态路径。公开角色索引按数据版本保存在同一环境私有桶的 `public-index/v1/characters.json`。公开讨论按主题和分页选项区分快照；游玩页重新检查作品公开范围，含临时联机身份的页面仅动态返回。匿名账号入口、用户栏目与永恒之海可在私有桶的 `public-shell/v1/` 复用相同构建、路由和语言的外层 HTML。首个请求直接渲染并写入框架，后续响应仍逐请求生成标题、主体、脚本、Cookie 和客户端状态；`public-shell` 记录来源 `MISS`、`MEMORY` 或 `R2`。用户主页快照同时检查账户公开状态及个人、关联内容版本。录像页在同一 SQL 中核对数据版本与目录快照后才复用对应筛选范围的精确总数。

### 作品库与标签筛选

`/games` 的无筛选首页和分页、单标签首页继续输出完整 HTML。带组合筛选的文档在水合后取数，构建时用当前发布包预生成匿名 `/games` 外壳，按界面语言、显式语言参数和分析配置选择 Worker 私有模块中的 HTML。响应的 `Server-Timing` 包含 `games-shell;desc=built`，若同时标记 `worker-first-fetch`，该请求是此实例的首次 HTTP 调用。会话、iframe 和授权请求沿用各自的渲染路径。标签组合筛选和翻页使用同样的构建外壳，响应标记为 `tags-shell;desc=built`，标签与页码标题由当前请求填入。两个路由可分别在目标环境的 Worker vars 中设置 `CATALOG_GAMES_CLIENT=false`、`CATALOG_TAGS_CLIENT=false` 恢复服务端列表，未设置时启用客户端路径。

浏览器向固定的 `/api/catalog` 发送条件请求，D1 主库版本相同返回 304。版本包含 DTO、公开目录、卡片版本和当前共享播放器大小。默认每次读取主库。可通过 `CATALOG_REVISION_REUSE_MS` 选择 0 至 3000 毫秒的复用窗口，设为正数时其他请求最多在该窗口内读到旧版本。作品新增、编辑、合并和撤下的成功响应通过 `X-Catalog-Revision` 返回最新版本。登录用户另从要求会话的 `/api/catalog/member` 读取会员增量。客户端只合并同一版本，私有响应使用 `private, no-store`。

目录显示依赖需要迁移 `0076_public_catalog_display.sql`。按完整的可比 24 小时窗口验收时，保留原始业务访问分母，将列表文档、路由数据、`/api/catalog`、`/api/catalog/member` 和 `/api/catalog/counts` 的 Workers CPU 一起核算，另记计数 DO 的 CPU。

角色和作者作品的默认页继续 SSR。匿名筛选和翻页共用构建外壳，在 D1 主库核对实体公开状态后填入实时名称，响应分别标记为 `characters-shell;desc=built` 和 `creators-shell;desc=built`。两个入口分别使用 `CATALOG_CHARACTERS_CLIENT` 和 `CATALOG_CREATORS_CLIENT`，设为 `false` 恢复该路由的服务端列表。按实体读取的 `/api/catalog/credits/:subject/:id` 使用文档版本、角色索引版本和目录版本核对署名、别名、剧透等级及稳定播放器依赖。游客与会员作品混排时，游客只收到会员项的分页位置。核算净 CPU 时计入该接口。

匿名用户动态的类型筛选、游标翻页和用户评论的分类、翻页使用构建外壳，水合后通过客户端路由载入数据。无筛选首屏仍输出完整 HTML。请求先检查动态游标，并用 D1 主库核对用户状态、评论栏公开设置与当前显示名。响应分别标记 `user-timeline-shell;desc=built` 和 `user-comments-shell;desc=built`。将 `PROFILE_TIMELINE_CLIENT` 或 `PROFILE_COMMENTS_CLIENT` 设为 `false` 可独立恢复对应子页的逐请求渲染。

### 下载流单变量对照

`DOWNLOAD_CORE_BYTES` 省略或为 `true` 时，Core Pack 内存条目直接写入 ZIP 缓冲。显式设为 `false` 仅恢复 Core Pack 的流包装，不能回退整个下载引擎。新引擎的聚合块与成品段共用原有槽位，不要求数据迁移或预热。按相同归档、播放器、缓存层与取消偏移比较 invocation CPU，分别记录完整交付、续传、取消、实际 R2 GET 及写入次数。[本地基准](./download-engine-benchmark.md)不能替代线上同流量对照。

## 单人 GitHub 发布

`Deploy` 的 `checks` 与 `candidate` job 在独立运行器中使用隔离配置执行既有检查，没有正式写凭据；前者执行类型、静态及领域检查，后者执行完整浏览器流程。手动选择 `target=production` 并点击 `Run workflow` 即确认发布该次固定 SHA；候选摘要记录 SHA、迁移清单及规范化 LF 后的 SHA-256。两组检查都通过后才进入正式 job，签出同一 SHA，生成并核对资源配置，构建、发布，最后执行正式 smoke。任何一组失败都会停止发布，没有第二次 Environment 审批。Codex 代为触发须已获得用户对本次发布的明确授权。

正式 workflow 自动核对迁移账本并应用候选中待执行的迁移，无需手动勾选；没有待执行迁移时直接继续部署，迁移失败则停止发布。手动选择 `target=production` 并运行 workflow 的确认包含本次候选中的待应用迁移，不包含数据修复、seed 导入或重建数据库。账本按文件名核对，不能证明历史同名 SQL 的内容一致，首发前仍须核对实际 schema。迁移发生在 Worker 发布前，需兼容短暂继续运行的旧 Worker；不兼容变更应单独安排停写窗口。本地 CLI 仍通过 `--apply-migrations` 区分包含迁移的发布与仅发布代码。

production Environment 不配置 required reviewers，继续保存正式 secrets 并限制只有 main 可以发布。主站正式 job 仅在手动选择 production 且候选成功时执行；共用该 Environment 的正式 Android Release 也在手动启动、构建校验通过后直接发布。独立 status Environment 同样不设置 required reviewers，保留 secrets 和发布来源限制。正式主站、状态服务和正式 Android workflow 使用 `production-maintenance` 互斥组；本地／API 维护仍需人工确保不与其并发。

正式 secrets 使用独立名称，避免回落到旧仓库级配置：

| production Environment secret | 内容 |
| --- | --- |
| `PRODUCTION_CLOUDFLARE_ACCOUNT_ID` | 已核实的正式 Cloudflare account |
| `PRODUCTION_CLOUDFLARE_API_TOKEN` | 正式部署所需 token，只在受保护 job 中注入 |
| `PRODUCTION_WRANGLER_CONFIG_JSONC` | 仅含正式资源的 JSONC，结构为本地 Wrangler 顶层；入口 routes 与获批的 Cloudflare 配置一致 |

staging 保留该 Environment 的 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`WRANGLER_CONFIG_JSONC`。配置生成器接受目标资源对象，也可从完整本地配置选择 staging；输出不携带另一环境的实际资源；staging 构建的未选中顶层不绑定远端资源，正式构建移除 staging 段。生产 token 不应另存绕过环境隔离的仓库级副本。旧仓库凭据先核对消费者和权限，再迁移或撤销，不能盲删仍在使用的凭据。

正式入口采用[主站社区 CNAME 优选](./main-ingress-selection.md)：原 Worker 的 `viprpg.org/*` Route 配合灰云 CNAME `cf.090227.xyz`。2026-10-08 已按负责人授权切换并同步正式配置 secret，routes 直接保存，不再加载或覆盖试用配置。后续正式 secret、Route、DNS 的变更及发布仍须取得对应目标和操作范围的确认。

玉露弹（作品 282）的联机空间默认使用 `netplay-hk.viprpg.org` 的自动选线房间池。香港正式进程监听本机 8788，独立于预生产 8787。`NETPLAY_SPACE_PATH` 采用空间外部地址中的固定中继路径编号，既有进程配置仍可使用旧环境变量名 `NETPLAY_ARCHIVE_VERSION`。正式 Environment 的 `PRODUCTION_NETPLAY_HK_IDENTITY_KEY` 与正式进程的签名密钥一致，由部署步骤随 Worker 发布。当前归档的旧 APK 同源入口进入按联机空间区分的同源房间池。归档 335 已进入回收站。

在「联机空间」顶部的「服务器管理」维护香港中继 `https://netplay-hk.viprpg.org`。新空间直接选择香港中继，再从作品维护页绑定。路径与签名规则见[联机空间配置](./staging-deployment.md#环境地址与配置来源)。迁移 `0081` 保持玉露弹原有路径、空间编号和作品绑定。BLACK JOKE with Online（作品 387）使用独立空间 289，自动路径为 `/api/netplay/v1/1000289/auto/`。切换既有空间前检查原房间池，退回 Cloudflare 时保留空间编号。

发布双路输入时先核对正式网站已提供同一候选的 Player。随后备份 `/opt/viprpg-netplay-production` 中的香港中继脚本，将同一提交的 `netplay-hk-relay.mjs` 安装为 `relay.mjs`，同步[香港中继的全部依赖模块](./staging-deployment.md)，包括 `netplay-spectators.mjs`、房间密码和结算模块，再重启 `viprpg-netplay-production`。重启会结束该进程内的现有房间。核对运行脚本及本机 8788、公网 `netplay-hk.viprpg.org/healthz` 返回的空间编号，随后从 `netplay_route.backup` 和 `netplay_ice_pair` 核对双路对局。

### 香港 VPS 一键自检

将 `scripts/netplay-hk-self-check.mjs` 与中继脚本部署在同一目录，在香港 VPS 执行：

```sh
sudo node /opt/viprpg-netplay-production/netplay-hk-self-check.mjs
```

命令只读检查正式进程的实际环境、Node `ws` 版本及 `setNoDelay` 实现、本机和公网健康接口、域名解析、Caddy/Coturn 状态、UDP 3478/443 监听、Coturn 与房间服务的共享密钥是否一致，以及最近的 `netplay_route_probe` / `netplay_route` 结果。密钥只输出匹配结果，不输出内容；失败项目使退出码为 1。预生产可传 `--service viprpg-netplay --origin https://netplay-hk-staging.viprpg.org`，服务名以实际 systemd 配置为准；非默认 Coturn 配置使用 `--coturn-config` 指定。

该检查不会修改 DNS、防火墙、配置或重启服务。VPS 本机监听和 DNS 查询不等于玩家侧 TURN 连通；Cloudflare 是否仅 DNS、云厂商产品防火墙及外部 Allocate/Relay 仍需另行核对。没有近期对局日志不代表连通失败。

## 本地准备与执行

Wrangler 顶层仍对应原正式 Worker，`env.staging` 对应预生产；没有为命名统一创建 `-production` Worker。`--env production` 是项目脚本的显式选择，不会再传给 Wrangler 追加名称。

```powershell
npm run deploy:production -- --plan
npm run db:production:migrate -- --plan
```

第一条仅显示本地资源与迁移清单，不构建、不连接远端。第二条只读查询正式迁移账本，显示已应用和待应用文件；它不调用会初始化账本的 `wrangler d1 migrations list`。

候选包含 `0019_unique_user_display_names.sql` 时，迁移计划还分页读取活跃和禁用账户的显示名，共用 `lib/display-name.ts` 的注册／改名规则，检查长度、非法控制字符及不可见字符上下文、NFC 与空白规范化，以及 ASCII 大小写冲突；报告只列数量和用户 ID，不输出昵称或邮箱。`⑨` 等兼容字符保留原样，不再因 NFKC 折叠被列为待修复。存在非法字符、旧名称需要 NFC／空白规范化或冲突时停止，不自动改名。修复须另行预览并取得具体账户范围的批准。应用 `0019` 后再次检查，通过才继续发布 Worker；发布期间应暂停注册和改名，避免旧 Worker 在检查和切换之间写入未规范化名称。迁移失败时保留现有 Worker，不以导入开发种子或重建正式库替代升级。

正式配置必须使用正确的 APP_ORIGIN／入口 routes、noindex、独立 DB／R2／限流 namespace、同 Worker 的 VIEW_STATS，并关闭 Workers.dev 和 preview URL。脚本校验本地配置及生成的部署配置。所有正式运行时 secrets 单独设置，不由部署流程复制开发值。

候选需已提交且工作树干净。人工确认后执行：

```powershell
# 只发布代码；有待应用 migration 时停止。
npm run deploy:production

# 此次确认也包括已列出的待应用迁移。
npm run deploy:production -- --apply-migrations

# 独立批准的数据迁移，不部署 Worker。
npm run db:production:migrate -- --apply
```

交互终端显示目标后要求输入 `viprpg.org`。已取得用户确认的非交互执行使用 `--confirm viprpg.org`；CI 在手动 production 运行的候选检查通过后传入此参数，不再等待 Environment 审批。`CI=true` 本身不放行。裸 `npm run deploy` 拒绝执行，必须指定目标。预生产用 `npm run deploy:staging -- --apply-migrations`。

## 首次正式初始化

2026-09-26 已按负责人本次部署授权完成首次上线：`viprpg-zh-archive` 绑定 viprpg.org，新 D1/R2 均名为 `viprpg-archive-production`。初始干净数据包括 930 个角色、132 个分类及 17,173 个对象（150,282,413 字节），不含开发用户和作品；schema、迁移账本、外键、逐表数量及全量对象大小／摘要已核对。首次数据清单和旧 Worker 版本／绑定记录位于本机忽略目录 `output/production-setup/`。

旧 `viprpg-archive-prod` D1/R2 和 staging 资源保持原状，不能当作当前正式数据源。当前正式身份来自部署绑定及 production Environment 配置。旧 Worker 版本使用旧 schema／origin，不应直接回滚它来服务新正式库；首发候选及之后的兼容版本才是正式回滚基线。

首次初始化采用以下步骤；日常部署不重复导入种子：

1. 确定正式 Worker、独立空 D1/R2、DO、限流 namespace 与 AUTH_SECRET；保存旧资源身份、Worker 版本和恢复方案。核实 TLS、邮件域验证、EMAIL binding 和 `noreply@viprpg.org` 实际发信。
2. 应用完整迁移链，记录首发 SHA、文件校验和与账本。用[干净种子](./staging-deployment.md#干净种子)准备经过审核的数据，只上传 manifest 指定对象；不导入本地／staging 的用户、会话或整库。软件包和更新频道另列发布清单。
3. 核对表数量、外键、R2 大小和摘要。负责人上线后自行完成邮箱验证与首次注册；正式站与预生产、开发环境一致，首个验证注册账号自动获得 `super_admin`，已有超级管理员时不重复授予。首次注册不需要额外运行维护脚本；根账户轮换仅在需要时按已确认的目标邮箱执行。
4. 核实部署计划后由负责人发布，确认正式 robots 允许索引、staging 仍 noindex、健康接口、邮件与匿名权限；UI／真实设备验收按任务授权另行执行。
5. 正式入口就绪后，再批准状态页和正式 Android／Kai 包发布。更新网站频道属于独立数据写入，不由 GitHub Release 自动触发。

## 主站入口与同源下载

公开 ZIP、页面和 API 统一使用 `https://viprpg.org`。2026-10-08 已按负责人授权使用原 Worker Route 与社区 CNAME，主站 managed Custom Domain 已解除；九项正式 smoke 返回 200，公开 ZIP 的分段字节和 ETag 与切换前一致。配置、切换及回退见[主站入口说明](./main-ingress-selection.md)。

同源安装器保留15秒网络等待限制、最多两次故障重连、强 ETag与Range续传、取消和现有进度。持续收到数据的低速传输继续下载，不因低于某个速率消耗重连次数。ZIP构建、缓存、版本固定、未发布对象的访问检查及归档字节协议没有回退；不复制或清理 D1/R2/DO及用户存档。

2026-10-06 已退休 `download.viprpg.org`、`download-asia.viprpg.org` 及独立下载 Worker。旧域名链接需重新从主站生成；缓存旧安装器的页面可能需要刷新。入口回退仅恢复同一个正式 Worker 的主站 Custom Domain，不恢复废旧下载入口，不回滚同源下载产品。

## 迁移、备份与恢复

`0001_init_archive_schema.sql` 为首发基线。正式初始化后冻结已应用 migration，后续结构、权限、触发器改动追加有序迁移，不再改写 0001；代码、固定开发种子和迁移账本同步。干净种子准备脚本在临时库执行完整迁移链，并在 manifest 保存每个文件的校验和。

旧环境已登记同名 0001 时不会再次执行该文件。发现历史账本、旧结构或不同数据基线时停止，单独准备转换方案；不把修改迁移账本伪装成结构已经升级。保护真实账户、业务记录、已发布 API、manifest、更新协议及用户离线存档；只为必要的实际升级保留兼容。

数据操作先核实目标 ID、前置状态与预期行数；R2 列出 key、摘要及全局引用，禁止按前缀猜测并删除。根账户轮换默认只显示计划，执行需 `--apply --confirm <目标邮箱>`，保留原子轮换、相关 session 撤销和审计。

根账户轮换的计划和执行先只读核对目标有效、邮箱已验证且没有单独禁用权限；有禁用记录时先由当前根管理员恢复，再重新确认轮换。授予根角色时在同一原子批次再次检查禁用记录，条件变化会使整次轮换失败并回退，保留原根角色及会话。

备份写明数据库身份、时间、迁移版本、R2 对象清单、存放位置、恢复顺序及验证结果。D1 备份不涵盖 R2 或 DO 浏览量；恢复能力、保留期、可接受的数据损失与恢复时间在实际发布方案中记录。敏感备份不得提交 Git 或上传公开 artifact。备份／恢复按已批准范围执行。

Worker 回滚不自动恢复数据。先确认旧代码能使用当前 schema，保留对应静态资源与绑定；已删除 R2 对象不能通过回滚 Worker 找回。写入失败或响应不确定时先核对远端结果，不盲目重试，不自动整库恢复。

## 检查范围

`smoke:production` 显式指向 viprpg.org，拒绝不匹配的 URL 覆盖、设置超时并拒绝重定向。它沿用 HTTP 状态检查，不能代替 schema 一致性、邮件送达、真实设备或完整业务验收。默认仅运行与改动相关的最小既有检查；新增测试和浏览器操作遵守 AGENTS 的授权边界。
