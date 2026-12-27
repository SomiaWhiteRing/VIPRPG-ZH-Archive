# 预生产初始化与验收

预生产入口为 `https://staging.viprpg.org`，允许匿名浏览。staging 配置必须设定 `SITE_NOINDEX="true"`：Worker 返回 `X-Robots-Tag: noindex, nofollow`，`/robots.txt` 禁止抓取。此设置不限制访问；需要保密时另行配置 Cloudflare Access。

## 环境地址与配置来源

| 环境 | 访问入口 | 配置来源 |
| --- | --- | --- |
| 本地开发 | `npm run dev` 输出的 `Local` 地址 | Vite 实际监听端口与请求 origin |
| staging | `https://staging.viprpg.org` | 本地 `wrangler.jsonc` 的 `env.staging`；CI 使用 staging environment 的 `WRANGLER_CONFIG_JSONC` |
| production | `https://viprpg.org`（2026-09-26 首次上线） | 本地 Wrangler 顶层；production Environment 的 `PRODUCTION_WRANGLER_CONFIG_JSONC`，见[正式手册](./production-deployment.md) |

staging 使用 custom domain，关闭 `workers_dev` 与 `preview_urls`。旧 Workers.dev 入口已弃用，不作为检查失败时的备用地址，也不从 Worker 名称拼接 URL。`smoke:staging` 固定 staging origin，`smoke:production` 固定正式 origin；不匹配的 `SMOKE_BASE_URL` 覆盖会被拒绝。

`wrangler.example.jsonc` 是结构模板，其中域名是当前目标，资源 ID 和名称保留占位符。被忽略的 `wrangler.jsonc` 只描述本机配置，不证明线上绑定；CI 由 `scripts/prepare-wrangler-config.mjs` 合成配置。修改本地文件不会同步 GitHub secret；生成的 `build/server/wrangler.json` 只代表那次构建所选环境。

正式站已在 viprpg.org 上线，网站与 Kai 当前客户端来源白名单均包含正式域名。历史 APK 不会自动更新白名单，须安装新版；旧远端资源继续保留，见[正式手册](./production-deployment.md#首次正式初始化)。Android 接入及具体构建来源见[导入说明](./easyrpg-android-import.md)。

运行包可使用 [easyrpg-delivery.json](../lib/archive/easyrpg-delivery.json) 声明的备用资源入口。对应域名须保留社区 CNAME 链，并将运行包路径 Route 绑定到同一环境的原 Worker；Environment 的配置 secret 同步保存这条精确 Route。它只供引擎和音色库的客户端传输选择，部署 origin、游戏安装和存档路径保持原协议。正式入口的新增、撤销与配置同步遵守[主站入口说明](./main-ingress-selection.md#运行包入口的预生产验证)的批准边界。

在控制台「联机空间」顶部配置服务器和空间。

1. Cloudflare 是内置选项。外部服务器在「服务器管理」填写一次名称和 HTTPS 地址，例如预生产的 `https://netplay-hk-staging.viprpg.org`。地址不含空间编号。修改地址会同步更新使用它的全部空间。
2. 在「创建空间」输入名称并选择服务器。Cloudflare 使用 `/api/netplay/v1/spaces/<空间 ID>/`。新外部空间使用 `/api/netplay/v1/<1000000 + 空间 ID>/auto/`，服务器需支持该路径及 Player 房间协议。本站只为对应环境的香港域名签发身份，其他外部服务需自行支持无本站签名的请求。
3. 在作品维护页选择空间并保存。同一空间的作品共享大厅。原双人作品保留 `EasyRPG.ini` 的联机声明。

新版 Kai 可以只用原生事件。上传时，站点在地图和数据库里识别 `@netplay party open`、`create`、`join` 和[新版指令](netplay-domains.md)的实际联网入口，入库时独立复核。无需补写 INI。显式禁用、超过 1 MiB 无法检查的 INI 都不会自动开通联机。旧归档和未绑定空间的作品不会自动取得入口。

多人房间要求播放器与中继同时支持 `kaiParty=1&roomAccess=1`。此参数选择协议，权限仍由空间和来源决定。配置了身份签名的香港中继只接受带签名的多人入口，包括访客。多人房有独立的房号和席位，不进入同号双人房，不继承双人房密码。仅应把多人房号当作公开编号。站内共享数值在空房释放时清除，跨会话保存请用[独立服务](netplay-party-server.md)。切换站内播放器前先按[运行包更新说明](maintenance-regression.md#easyrpg-网页运行包更新)导入支持多人房间的构建。

新版 `lock watch` 和 `roll watch` 在阶段 4 收到中继的 `watchCursor` 后可以尝试短断续看。观众仍需通过原入口鉴权和名额检查，服务端核对局号、种子、地图和帧范围后从首个未收齐帧继续。没有预留观众位，不能取得选手的恢复令牌。旧版观众和回放读者断线后仍需重新加入。香港中继的 `netplay_party_connection` 事件记录退出、超时和续看时的角色、席位、已收齐帧数及游标，不记录票据。定位错误 9 时先看同局最早的离开或超时事件。

新版多人入口按连接协商功能。模式 1 的混合选线默认关闭。作者取得玩家同意后可打开 WebRTC 直连预测，确认与回放始终走中继。模式 2 的房主裁决、自动回合和临时地图使用站内中继。持久世界、个人或队伍宝箱、留言、排行榜和幽灵需要另行配置[独立服务](netplay-party-server.md)和签名入口。更新教程或中继不会自动替换网页播放器，也不会启用独立服务。

多入口游戏可在 UTF-8 的 `EasyRPG.ini` 里用 `[NetplaySpaces]` 声明每项的稳定键和显示标签。作品维护页按声明顺序为每项提供空间下拉框，绑定按作品和键保存。默认入口由 `[Netplay]` 的 `DefaultSpace` 声明，省略时使用首项。仅使用 `Enabled=1` 的旧包沿用一个下拉框。

```ini
[Netplay]
Enabled=1
DefaultSpace=1.1.0

[NetplaySpaces]
1.1.0=1.1.0
1.2.0=1.2.0
```

联机空间绑定作品，同一空间内各客户端需使用相同的对战规则、输入含义和同步事件。翻译、素材和界面调整可沿用原空间；影响对战同步的更新使用新空间，避免已打开的旧版与新版进入同一场对局。

香港中继在首次收到有效的本站签名时创建对应空间的大厅和房间池。访客也由网站签名。每次连接均核对路径和空间编号，新空间无需改环境变量或重启。固定路径继续由 `NETPLAY_SPACE_PATH`、`NETPLAY_NEXT_SPACE_PATH`、`NETPLAY_GYOKURO_V12_PATH` 和 `NETPLAY_EXTRA_SPACE_PATHS` 提供，保留原游戏配置和 Toy 白名单。固定路径不要占用从 1000001 起的自动编号。

`/healthz` 的 `spacePathIds` 只列固定路径，`dynamicSpaces` 表示已启用签名动态空间，`activeRooms` 汇总所有路径的双人房、多人比赛房和玩法频道，`activePartyConnections` 包含仍在读取回放的多人连接。`/online` 只统计大厅连接。重启会中断房间，更新脚本前检查两个健康计数都为 0。旧版若没有后一字段，请另查多人连接。验证动态空间须使用网站下发的完整地址，直接访问未签名的动态路径会返回 404。

香港中继每个进程的固定空间、动态空间和选线路径共享多人预算。每进程最多 48 条多人连接、同时两场比赛、每场 8 名选手和 2 名观众，总观众数 4。录像已用及预留共 8 MiB。每秒合计 16000 包和 2 MiB 应用下行，单房分别为 8000 包和 1 MiB。非比赛流量另受总额四分之一限制。地图和临时世界每区最多 8 人，单频道仍可分区容纳 32 人。双人房沿用原协议和资源策略。

两套服务通过各自的 systemd `StateDirectory` 保存 `party-usage.json`，目录不可共用。以 `NETPLAY_PARTY_MONTH_GIB` 设置各自的月度规划值，预生产 50，正式 200。按北京时间自然月累计双向应用字节及每条消息 100 字节估算开销，每 30 秒更新，正常退出时补记。达到 90% 或计量故障暂停新多人接入和开赛，到 100% 结束非比赛连接。已开始的比赛保留结算及短线恢复机会。计量文件只含年月与估算字节，不含身份。该估计不含其他服务，实际总量需与运营商账单核对。

健康响应的 `party` 分列比赛、观众、频道连接、录像、发送队列峰值、流量和准入状态。`estimatedBytes` 是本月估算量，其他流量计数从进程启动开始累计。回执到期后由定时扫描释放，临时世界和回放释放后回收空池。更新或回退时保留计量文件。

联机优选入口 `netplay-staging.viprpg.org` 使用社区 CNAME 和精确的 `/api/netplay/v1/*` Route，由预生产配置生成脚本加入同一个 Worker。使用 Cloudflare 托管的作品可以在预生产网页版游玩地址加 `?netplayEdge=1`，通过该入口以访客身份进入同一房间池。对照测试使用 WebSocket 的实际双端往返时间。

预生产玉露弹（作品 18）的联机空间使用 `netplay-hk-staging.viprpg.org`，Cloudflare 仅解析香港服务器的公网 IP。[香港联机服务](../scripts/netplay-hk-relay.mjs) 以 Debian 的 Node.js 和 `node-ws` 运行。`NETPLAY_SPACE_PATH` 对应中继地址的固定数字路径，兼容既有配置中的 `NETPLAY_ARCHIVE_VERSION`。Caddy 将 HTTPS 和 WebSocket 转发到本机 8787 端口。预生产 Worker 和香港服务使用同一份 `NETPLAY_HK_IDENTITY_KEY` 签发及验证昵称和头像，访客使用默认头像。

若当前网络在香港预生产域名的 TLS 握手阶段重置连接，访客可在网页游玩地址或 `/api/works/18/web-play` 上加 `?netplayHkBackup=1`，使用同一台服务器已配置的 `85-189-41-214.sslip.io`。该选项只改变香港预生产的访客入口，保留空间、房间池和签名校验。登录用户、Toy 和正式网站沿用原入口。它不会改变设备代理或启用玩家间直连。复测时核对两域名的解析、证书和 Caddy 目标，确认联机套接字直达香港公网地址。服务器更换 IP 时同步核对备用域名。

### 玉露弹日语版 1.2 候选

1. 从独立仓库用 1.2 和 1.1 两份日文原版生成 `Gyokurodama-Netplay-ja-1.2.0.zip`，上传根目录为工程根的整包，保留 `GyokuroRules.ini`、两组地图和版本专用素材。当前单工程共用大厅地图 22，回放场地号由清单映射。
2. 为 1.2 分配未使用的香港数字路径。中继原有的两个路径保持不变，增加 `NETPLAY_GYOKURO_V12_PATH`，在可重启时更新中继。检查 `/healthz` 包含新旧路径。新路径录制的对局携带规则版本，历史录像沿用 1.1.0。
3. 既有 1.2 空间沿用固定路径的 `auto/` 房间池。先发布支持归档声明的站点，再按作品和规则键准备两项绑定。预生产使用日语候选作品。作品 18 可作为旧中文客户端保留。没有入口声明的旧日语包仍兼容原来两个 Worker 空间变量，供已发布旧归档回退使用。
4. 确认上传和绑定期间日语作品不会把旧归档和新空间或新归档和旧空间配对提供给玩家。可以先在非公开候选作品上同时准备归档与绑定，再开放验收。正式操作前预览实际作品、当前归档、原空间、新空间和切换窗口。日语作品 286 上线时中文版 282 继续留在原空间。回退时将日语归档和绑定一起恢复。
5. 验收同一 Kai 实例在地图 22 按 Shift 切换空间、日语 1.2 对战及经典规则与旧中文互通。各播放一条合并工程之前录制的 1.2 和 1.1 录像，核对原场地号、实际地图和终局。胜率页检查两种版本的总场数、个人筛选和导出图。正式发布另行确认。

### 玉露弹 Bilibili Toy

Toy 与网页版共用玉露弹联机空间、香港中继及回放索引。预生产使用部署变量 `TOY_NETPLAY_WORK_ID=18`，正式使用独立的 `PRODUCTION_TOY_NETPLAY_WORK_ID=282`，两者分别传给对应 Worker 的 `TOY_NETPLAY_WORK_ID`。香港服务的 `NETPLAY_TOY_SPACE_PATH` 填该作品已绑定的外部中继路径编号，用英文逗号分隔。按环境逐项核对作品当前的 `netplaySpaces`，不要直接沿用旧包路径。两端需要部署包含 Toy 接口与中继来源配置的同一版本。来源目前为 `https://www.bilibilitoy.com`，以实际 Toy 内容帧为准。Worker 通过独立 API 处理 Toy 会话、个人回放和带录制授权的上传。

玩家点击「开始游戏」时调用 `toy.getUserProfile()` 请求昵称和头像，并使用 B 站按账号隔离的云存档恢复联机凭证。官网以凭证映射参赛账户并签发入房权限。取得授权时，双方在大厅和回放里使用 B 站昵称与头像。资料请求失败或被拒绝时，沿用官网的访客昵称和默认头像，已恢复的联机凭证仍可用于个人回放。重新登录同一 B 站账号、进入同一个 Toy 可恢复个人回放。联机身份独立于 `toyOpenId`。独立的预生产和正式 Toy 使用各自的云存档空间。

Toy 联机账号以云存档随机凭证的哈希映射到原有 `users.id`，不发网站登录会话，不计入普通注册用户。每个环境独立部署一个玉露弹 Toy，`toy_user_profiles.toy_id` 使用逻辑名称 `gyokuro`。SDK 返回的可选 OpenID 仅用于校验同一凭证下的资料关联，不作为登录证明或合并依据。B 站昵称、头像引用与授权时间保存在独立资料表。头像按内容存入对应环境的 `ARCHIVE_BUCKET/toy/avatars/aa/bb/<sha256>.png`，只提供仍有引用的图片，响应禁止缓存。旧版共用头像只解除引用，交由原有垃圾回收处理。

「停用资料」会清除本站保存的昵称、头像关联和 OpenID 摘要，并在云存档记下选择。停用后回放显示匿名账号名，保留个人回放与收藏。此操作不修改 B 站平台授权。补授权或停用时，Toy 通知当前播放器替换各版本的签名入口，并在已有大厅和房间连接上提交同一空间的新身份。中继校验签名、账号和规则后重新推送目录，保留已开始的比赛和录像归属。部署时先更新中继，再发布 Worker 和对应 Toy 包。

Toy 直接使用主站的 `WebPlaySurface`、布局编辑器和键盘选择器。移动端保留转向和调整入口，默认显示十字键、A、B 和圆形上箭头（Shift），右下三个动作键按等边三角形排列。人物按钮打开资料及授权状态。通过 `getAuthorProfile` 和 `getAuthorRelation` 读取 UP 主资料和关注关系，点击关注入口调用 `navigate` 前往作者空间，返回后刷新关注关系。调整面板中选择动作键后可自定义，选择其他动作已使用的键会交换映射。横竖屏布局分别保存在本机。

对齐本地和目标网站的 Kai 运行包版本后生成候选。命令从目标网站读取玉露弹当前公开归档，生成带资源索引的 Toy 目录。归档升级后重新生成 Toy 包。打包时将入口 index.html 和版本目录放在 ZIP 根目录。会话请求失败或缺少匹配的默认联机空间时，仅启动本地游戏。

```powershell
node scripts/build-gyokuro-toy.mjs staging output/gyokuro-toy-staging
```

在 Toy 创作者账号开通后端权限后，用有 Toy ID 的限制访问版本验收。新建草稿的 CLI 预览实测缺少 Toy ID。用一个 B 站玩家和一个已登录的预生产官网玩家进入同一个房间，完成选人、对局、结算及回房，核对双方「我的对局」出现同一场录像并可以播放。再从新的浏览器会话使用同一 B 站账号检查回放归属。对外发布前核对 App 的横屏、触屏、音频及 WebAssembly 装载。

正式启用时按[正式部署手册](./production-deployment.md)确认目标和范围，有授权时使用作品 282 和对应版本的正式中继路径构建及配置。

在网页版游玩地址加 `?netplayTurn=1` 进入独立的香港 UDP TURN 房间池。该入口要求双方经 coturn 中继，连接失败时房主留在原房间等待，来客可从大厅重新加入。coturn 在香港服务器的公网 IPv4 和 IPv6 上监听 UDP 3478，两类连接都使用同一服务器的 IPv4 分配 UDP 49160–49259 中继端口，中继对端限定为同一服务器上的分配。野草云 P 型 VPS 还需在客户中心的产品防火墙规则中允许 `net0` 入站 UDP 3478。香港联机服务使用与 coturn 配置一致的 `NETPLAY_HK_TURN_SECRET` 签发短期凭据，实际使用的中继协议见香港服的 `netplay_ice_stats` 日志。

使用 `?netplayTurn=443` 可单独测试 UDP 443。该房间池使用 coturn 的 IPv4 和 IPv6 辅助监听地址，沿用同一组中继端口和凭据。野草云产品防火墙需放行入站 UDP 443，coturn 的 systemd 服务通过 `CAP_NET_BIND_SERVICE` 绑定该端口。

香港服务与 Cloudflare 房间服务的直连候选均包含本站香港 STUN：`85.189.41.214` 和 `[2001:df1:7880:6::953]`，各使用 UDP 3478、443，同时保留原有公共 STUN。共用 Coturn 同时提供 STUN Binding 和 TURN，配置已移除 `no-stun`；TURN 的短期凭据及中继限制保持不变。调整该配置需备份并重启 Coturn，会中断正式及预生产的现有 TURN 会话；发布前应从服务器外分别验证四个 STUN 地址。

新版分玩法指令的权限、资源范围和测试方法见[按玩法接入联机](netplay-domains.md)。

预生产网页版默认进入自动选线房间池。配套安卓安装版也通过网站取得同一个房间入口。Player 通过 `routeSelection=1` 声明支持，双方支持时并行测试 WebSocket、直连和可用的 UDP TURN，房间服务收到双方确认后宣布房间就绪。双方同时声明 `routeInputMirror=1` 和 `inputProtocol=1` 时测试 UDP 3478，其余客户端组合沿用原有选线和 UDP 443。网页版使用 `?netplayDirect=1` 对照直连及其 WebSocket 兜底，使用 `?netplayRelay=1` 对照纯 WebSocket 转发。两台设备使用同一入口。部署香港房间服务时，`netplay-hk-relay.mjs`、`netplay-route-selection.mjs`、`netplay-diagnostics.mjs`、`netplay-ice-stats.mjs`、`netplay-room-password.mjs`、`netplay-recording.mjs`、`netplay-finish.mjs`、`netplay-session.mjs`、`netplay-adapters.mjs`、`netplay-gyokuro.mjs`、`netplay-party.mjs`、`netplay-party-budget.mjs`、`netplay-party-routes.mjs`、`netplay-party-turns.mjs`、`netplay-party-world.mjs`、`netplay-party-domains.mjs`、`netplay-party-realms.mjs`、`netplay-party-realms-store.mjs` 与 `netplay-spectators.mjs` 放在同一目录。

按香港中继路径编号配置 `NETPLAY_SPACE_PROFILES`，使用 JSON 对象，例如 `{"1":"gyokuro","2":"iron-busters","3":"my-game"}`。键取自 `/api/netplay/v1/<编号>/`，不使用作品 ID 或数据库中的空间 ID。新增纯 V2 游戏只需声明游戏标识，沿用两席确认和观战传输。只有需要兼容旧角色、装配字段的游戏才需要在 `netplay-adapters.mjs` 登记投影转换。未指定的空间兼容原有大厅设置，已有玉露弹专用路径继续沿用对应校验。切换前检查 `/online` 并备份服务模块和配置，切换后复核 `/healthz` 的路径列表。

玉露弹的 Web 观战需要同时具备支持观战的香港中继、Kai Web 运行包和游戏包。先检查中继的模块齐全，再按环境发布对应 Player 与中日文游戏归档。部署前可运行 `node --test scripts/netplay-spectators.test.mjs`，使用本机回环 WebSocket 验证加锁、换席、续播、输入分歧和胜场。旧房间服务和混用旧客户端的对战保留原协议。

观战方只使用大厅目录连接。选手在房内准备和换席时通过房间连接确认座次，选人后锁定阵容。首位观众入席才开始从选手的目录连接接收每席的已确认输入和开局状态，中途加入由中继复用缓存。观众不会参与对战的选线、输入确认和结算。最后一人主动离席一秒后停止观战推送。意外断开时保留 15 秒续播窗口，比赛中也主动检查目录连接。重新连接从最后连续收到的帧开始补齐。若旧会话已过期，停止旧画面的等待，重新核对入席资格。观战和房内胜场只用内存，重启服务会结束房间。原有赛后录像上传仍沿用下方的协议。

双端复测时，在同一空间另开观众。核对提前入席、中途加入、X 离席、连战，以及观战期间断开目录连接后重新接入。让已准备的选手用左右键尝试切换，检查「取消准备」没有切换箭头。取消准备后再切到「观战」。房主转入观战席时确认对手接管设置。原房主重新上场后，核对观众看到的两张选手卡和各自的房内胜场。选线尚未结束时，新选手应已能准备和取消准备，双方准备且线路就绪后再进入选人。核对终局帧、比分和实际对战线路，观众离开不得触发选手重连。观战延迟受设备处理速度和网络条件影响。

自动选线保留直连。当双方支持双路、选线结果需要中转、WebSocket 和 UDP TURN 均可用时，房间服务在选线确认中保留两条线路。房间消息和开局确认走 WebSocket，局内输入立即传送，由 Player 按帧去重并交给原对战逻辑。浏览器通道积压时合并最新输入历史与确认。UDP 通道关闭后，WebSocket 继续传送同一格式的输入。WebSocket 异常断开时，对战可经仍在线的 UDP 通道继续，Player 同时尝试在 15 秒内恢复房间连接。香港中继在直连和双路对局中每 5 秒探测控制连接，收到上一条心跳应答后再发送下一条。Player 连续 10 秒未收到心跳时，携原席位凭据重连，保留已有的 RTC 通道。双路协商给探测预留最多 9 秒，再给双方确认预留 3 秒。通过 `netplay_route.backup`、`backupTurnPort` 和 `netplay_ice_pair` 核对实际启用的路径，用 `netplay_backup_closed` 和 `netplay_control_resumed` 识别局内回退及恢复。

支持单向补发的 Player 在自动选线时声明 `routeInputAssist=1`。仅当两席都支持该能力、双路与 INP1，且最终选中 WebSocket 时，香港房间才在 `commit` 中附带 `inputAssist`。值为 `direct` 时保留双方已连通的直连作为额外输入路径，`standby` 时没有这个副本。房间控制、开局与结算仍沿用原路径。后台复测使用自己的连接，不替换当前输入通道。只升级一端或只升级房间服务时，不启用额外路径。

两席都声明 `routeRecovery=1` 且使用 INP1 时，香港房间在选中直连后下发 `directRescue`。有未确认输入且确认进度停止 150 ms（首个确认前 500 ms）时，发送端同时通过 WebSocket 补发输入历史。最后一次触发后保留副本 1.5 秒。接收端按帧号去重。房间主选线仍为直连，香港入口只统计补发期间的 WebSocket 副本，不可用副本之间的间隔推断直连质量。

主选 WebSocket 时，若 5 秒内累计出现 3 次至少 100 ms 的交付间隔，或开始发送输入后连续 250 ms 未交付新帧，接收端可请求 `input-gaps`。房间为两席协商一条独立的 TURN 连接，每席均可用 UDP 443 或 UDP 3478 重新申请转发地址，两端不必选中同一端口。仅向报告间隔的接收端发送时，才交替使用两条可用的 TURN 通道，每包保留未确认的输入历史。

如果原 TURN 连接先关闭，房间立即启动同一套协商，双方均可接替传送，不等到进入对局或出现 3 次间隔。同一配对连战时沿用额外连接。双方支持 `routeRecovery` 时，额外连接失败可在 750 ms 和 3 秒后各重试一次。每轮只发起一次重试，旧轮次的信令不再转发。协商期间不等待，WebSocket 始终保留完整副本。额外通道不承担控制重连。沿用现有端口、凭据和客户端协议。

排查时按同一对局的发送方向对齐，不能把不同设备的绝对时钟直接相减。诊断快照里的最大值可能来自不同时刻。界面继续显示原有探针 RTT。

| 观测位置 | 字段 | 读法 |
| --- | --- | --- |
| 发送端 | `inputMaxSendGapMs` | 本地生成相邻新输入的最长间隔 |
| 香港房间 | `relayIngressGaps100`、`relayIngressMaxGapMs` | 该席经 WebSocket 发来且推进帧号的输入，间隔达到 100 ms 的次数和最长间隔 |
| 香港房间 | `relayForwardPeakBytes` | 将这些新输入转给对手前，目标 WebSocket 发送队列的字节数峰值 |
| 接收端 | `inputMaxRtcHandoffMs` | 宿主收到带输入的 RTC 消息后，交给游戏 Worker 的最长耗时 |
| 接收端 | `inputSilenceMs` | 采样时距离上一次交付连续输入的时间，尚未恢复的断流也可见 |
| 接收端 | `inputGaps100`、`inputMaxGapMs` | 将连续帧交给播放器时，相邻批次间隔至少 100 ms 的次数和最长间隔 |
| 接收端 | `inputViaSocket`、`inputViaDirect`、`inputViaTurn`、`inputViaTurn443` | 各路径最先送达且已交付的帧数，不包含结算修复帧。每包可能包含多帧 |
| 发送端 | `inputAckOnly`、`inputAckRttMs` | 单发确认的次数，以及最新确认帧从生成到收到确认的耗时。后者包括对端等待捎带确认的时间 |
| 发送端 | `inputPeerBuffered` | 上一份推进帧号的对端包中，确认本端的帧号超出对端自身最新输入的帧数，最小为 0 |

通过 `netplay_input_assist.reason` 区分 `input_gaps` 和 `backup_closed`。发起协商不等于传输成功。`path=turn443` 与 `inputViaTurn443` 沿用已发布的字段名，分别表示辅助连接和它先送达的输入帧数。确认连接实际使用哪个端口时，在各席 `netplay_ice_stats` 中找到 `selected` 的连接对，按其 `local` 编号核对本地候选的 `serverPort`。若浏览器未报告端口，不推断。

原有 `rtcInputPacketsSent` 等计数仍描述原 RTC 通道，不能据此推算所有路径的总发包量。碰到局间从中继切为直连的情况，按局号对齐 `end` 和 `netplay_route`。切换前保存的计数和该局原选线继续用于结算日志，下一场再使用新连接的统计。

双方使用 `inputProtocol=1` 时，自动选线优先考虑双方各自 8 个探测回复中最多缺失 2 个的直连或 TURN 路线，再按原有延迟指标比较这些路线。没有这样的 UDP 候选时沿用原评分和 WebSocket 兜底。选择 TURN 且支持双路时继续保留 WebSocket＋TURN；旧输入协议不使用丢包容忍优先级。`netplay_route_probe` 按空间、房间和 `round` 记录探测开始、各席位 8 个 RTT 样本及缺失数、最终评分与选择依据；最终双路结果以 `netplay_route.backup` 为准。

Player 通过 `routeIceDiagnostics=1` 声明支持自动选线 ICE 诊断，服务在 `start` 消息中通过 `diagnostics` 启用。`netplay_route.iceDiagnostics` 按席位记录支持情况，统计时据此区分旧客户端与缺失的诊断。新版 Player 在每条 RTC 候选启动后 2 秒、6 秒、被选中、失败或被淘汰时采集摘要，以 `route:` 前缀的 JSON 消息（`type` 为 `ice-stats`）上报。日志事件为 `netplay_ice_stats`，按空间、房间、`round`、`seat`、`path` 关联到同轮 `netplay_route`，原有阶段每个阶段只记一次，状态变化快照按 `stateIndex` 去重。摘要包含 ICE/DTLS/两个 DataChannel 状态、带相对时间的里程碑、候选 IP/端口和关联地址、IPv6 范围、候选交换/应用计数、STUN 节点及错误、候选对检查收发计数；不收集完整 SDP、TURN 凭据或令牌。`netplay_ice_failure` 在候选报错时单独记录原因，便于识别终止后最终摘要未送达的情况。淘汰候选的最终采集最多持续 250 ms，选线和游戏不等待采集完成；中途断开控制连接时摘要可能缺失。

诊断时先分开计算“双方直连就绪”“双方完成测速”和“最终选中直连”，按 `round` 去重。用双方 `localSignals`/`remoteSignals` 检查公网候选是否生成并交换，用 `ipv6Scope=global` 区分公网 IPv6 与链路本地/ULA；远端地址被浏览器隐藏时优先看候选信令摘要。STUN 701 只代表某次地址发现请求不可达，不能独自证明所有 STUN 都失败。候选对已经发出检查但没有响应，说明该路径不通，仍不足以区分 NAT、终端防火墙或运营商丢弃；不同 STUN 映射须比较相同关联地址和端口，不能把不同本地 socket 的端口差异当作对称 NAT。`discarded` 表示选线结束后关闭候选，不等于 ICE 明确失败。只记录了早期阶段、没有最终摘要的轮次保留为未确定，不按推测填充失败原因。

新版诊断为每个 PeerConnection 生成 `connectionId`，每份快照包含 `sequence`，候选对的 `number` 在同一连接内稳定。沿用空间、房间、`round`、`seat`、`path` 关联双端；候选对编号不跨设备通用，双端候选需按实际地址、端口及信令对应，浏览器隐藏的地址仍保留未知。`serverAtMs` 是房间服务接收时间，`elapsedMs` 是客户端连接内的相对时间，不能假设双方设备时钟一致。候选对的 `sampleAtMs` 和 `delta.intervalMs` 来自同一客户端的统计时间；计数增量只比较时间递增且计数未回退的快照。

`serverHost`、`serverPort`、`serverScheme`、`serverTransport` 记录浏览器实际提供的 STUN/TURN URL 摘要，支持香港 IPv4/IPv6 的 3478/443；STUN 错误带 `firstAtMs` / `lastAtMs`。`configuredServers` 仅说明下发配置，不证明请求成功，也不将缺少来源信息的候选强行归给某个服务器。日志不保留 TURN 凭据、完整 SDP 或错误自由文本。

除原有采样外，ICE、连接、收集及通道状态变化会触发 `phase=state` 快照，100 ms 内合并，每个连接最多 12 份，`stateIndex` 用于接收端去重。失败及最终快照不受此上限影响。`stage` 描述可观察阶段：`peer_setup`、`signaling`、`address_discovery`、`ice_checks`、`dtls`、`data_channel`、`ready`，证据不足为 `unknown`；`wasReady` 表示通道曾就绪。它们不自动判断 NAT 类型或认定运营商丢包。`netplay_route_probe` 另记录 `signalsForwarded`、`probe_timeout` 和 `confirmation_timeout`，区分探测未完成与双方选线确认未完成。

客户端关闭房间前通过原控制连接发送 `room:leaving` 诊断，服务记录 `netplay_client_close` 及客户端报告的 `reportedRound`。原因区分 `local_leave`、`room_replaced`、`transport_ended`；候选最终快照还区分 `route_not_selected`、`connection_replaced`、`peer_left`、`route_ended`。该消息不要求确认，不参与退房逻辑；控制连接已经断开时可能缺失，不能仅凭没有退出标记就认定网络故障。旧协商与自动选线共用同一快照解析器，旧客户端仍可上报原有字段。新字段需发布对应 Player 运行包和房间服务后生效。

读取 systemd JSON 日志时使用 `journalctl --all -u viprpg-netplay-production -o json`，否则较长的 `MESSAGE` 可能输出为 `null`，导致 ICE 快照漏计。本批正式发布按批准范围在共用 Coturn 中开启 `verbose` 和 `log-binding`，通过既有 `log-file=stdout` 记录 Binding 与 UDP 端点信息；启停需备份配置并重启 Coturn，会中断正式和预生产的 TURN 会话。后续停止采集时仅移除这两项日志设置，保留 STUN/TURN 与凭据配置。服务端记录只能证明服务器收到／处理了相应请求，不能观察双方直接传输的 ICE 检查，亦不能按浏览器 `round` 直接匹配 STUN 事务。

房间建立时生成四位密码，默认关闭。大厅只接收 `locked` 标记，支持 `roomAccess=1` 的成员通过私有 `room:settings` 消息取得开关与密码。新版 Player 在 WebSocket 接通后发送 `room:join`，服务校验当前房间和密码后才占座、协商线路。房主通过 `room:password` 修改设置。香港服务与 Cloudflare 房间服务使用同一口令格式，无密码旧客户端仍可进入未加锁房间。数字输入及第三行“密码”的显示由游戏事件负责。

配套 Player 通过 `diagnostics=1` 请求局内诊断，房间服务确认支持后接收 `netplay_stall` 日志。日志包含实际等待输入超过 100 ms 的起止、每五秒的累计等待及帧进度、输入确认和补发计数、发送缓冲、页面可见性、暂停状态，以及主线程和游戏线程的调度停顿。通过房间、座位、对局 ID、客户端序号和帧号关联双方记录。持续时长使用单调时钟，设备时间可能存在偏差。控制连接恢复期间最多暂存 32 条事件，并记录丢弃数量。

诊断协议 `v: 1` 中的字段可独立增加。接收端保留认识且校验通过的字段，忽略未知字段。事件类型和必要字段继续按协议校验。

新版 Player 使用 `recording=2` 协商。开打时房间服务分配同一对局 ID，使用现有联机身份密钥签发记录账号、作品和席位的上传凭据。Player 在 IndexedDB 中分批保存输入、接收时刻、开局随机数状态、确认帧检查点和结算事件。第 0 帧为双方的中立输入，记录从第 1 帧开始。终局补发和比分确认沿房间协议实时发送。

结算或退房后，Player 通过 `POST /api/netplay-recordings/upload` 合并上传本地分段，断网时保留队列。进程被强制关闭时，重新打开游戏会尝试上传已落盘的分段，结束原因为 `interrupted`。网站根据凭据写入 D1 对局索引和 R2 的 `netplay-recordings/v1/<对局>/<席位>/<序号>.json`。旧版 `recording=1` 沿用局内上传协议。

参战账号可从 `GET /api/account/netplay-matches` 查到自己的对局和席位。核对完整记录时，比较双方的比分和结算帧、每个席位的分批序号及结束原因。强制退出且未重新打开游戏时，可使用已上传的对手记录和房间服务日志排查。

双方的 Player 与游戏均支持终局同步时，Player 将结算帧、比分和该帧之前的尾部输入发给对手。房间服务收到双方相同的终局报告后确认结果，游戏才显示结算并计胜场。预测窗口耗尽后连续 10 秒收不到新的连续输入会中断本局。本地算完后等待房间确认最多 16 秒。超时或终局分歧按 `finish_timeout` 或 `finish_mismatch` 写入对局记录，双方回房且不计胜场。房间的 15 秒控制连接恢复窗口独立计时。

`inputSentPackets` 和 `inputRepeatedFrames` 统计 Worker 发起的发送及其中重复携带的帧。`rtcInputPacketsSent` 统计实际交给数据通道的消息，`rtcInputReplacements` 记录发送缓冲拥堵时被更新的待发副本。比较这些计数和 `inputPending`、`inputAckAgeMs`，可区分等待对端确认和本机通道积压。

双方 Player 声明 `inputProtocol=1` 时，香港服务在 RTC 协商中启用抗丢包按键协议，并将实际协议记入 `netplay_route.inputProtocol`。开局和房间消息继续可靠传输，RTC 输入走无序、不重传的独立 DataChannel。每包重复尚未确认的逐帧输入，接收方去重、补齐后交给原回滚时间线。停止产生新帧时仍每 50 ms 尝试补发。浏览器发送缓冲未清空时，只保留最新输入历史并合并最新确认，避免旧副本积压。协议使用对局 ID 隔离旧包，最多保留 256 帧。双路对局在 WebSocket 上也传输此格式，普通纯 WebSocket 对局沿用原输入协议。

## 干净种子

不要把本地开发数据库整体上传到远端。准备独立的预生产导入包：

```powershell
npm run db:staging:prepare -- --output output/staging-seed/candidate
```

脚本只读固定快照，校验源数据库与文件 SHA-256，并按完整迁移链建立临时 schema，验证外键和完整性。允许导入的对象为游戏角色、别名、分类及归属、来源、角色素材、已审核脸图、头像与默认头像、默认表情、已发布的链接卡片（当前八个），以及这些记录引用的 blob。另包含固定种子中的自定义账户角色及其功能授权，保留说明、优先级、状态和开放配置；不导入用户与角色的分配关系。链接保留富文本介绍、按钮、排序、来源网址和图标；软件版本、安装包与发布频道不导入，发布序号从零开始。用户和归档溯源字段置空；账号、会话、作品、作者、目录、论坛、评论及其他互动记录不导入。内置角色权限来自当前 schema。

生成的 `data.sql` 仅含允许的数据；`statements.json` 保存同一组 SQL 语句，供逐批导入；`manifest.json` 记录逐表数量、文件清单及校验和，以及完整迁移文件列表和 LF 规范化 SHA-256。`source.sqlite` 是本地验证中间文件，包含完整开发快照，不能上传；整个 `output/` 都不进入 Git。

首次发布使用空的 D1 和 R2。配置目标 binding 后，先执行完整候选验收，再应用完整迁移链（从 `0001_init_archive_schema.sql` 开始），按 `statements.json` 顺序逐条调用 D1 query API，并按 manifest 的 key 与元数据上传 R2 对象。SQL 每条语句限制在 90 KB、100 行以内，避免 D1 编译大量 VALUES 时触发 `SQLITE_NOMEM`。记录成功批次，遇到响应不确定时先核对数据库，不能盲目重试 INSERT。导入后核对所有表数量、`PRAGMA foreign_key_check`、迁移账本以及每个远端对象的大小和摘要；用户和作品必须为零。此导入不是日常部署步骤，不能反复向已有数据库执行。

## 配置与发布

1. 在被忽略的 `wrangler.jsonc` 中配置 staging 的独立 D1/R2、`staging.viprpg.org` custom domain、对应 `APP_ORIGIN`、`EMAIL_FROM=noreply@viprpg.org`；关闭 staging 的 `workers_dev` 和 `preview_urls`。
2. 启用 viprpg.org 的 Email Sending，核实 DKIM、SPF、DMARC 和 return-path DNS。为 staging 设置独立的 `AUTH_SECRET`；不导入开发账号。首个账号在步骤 4 部署完成后由站点负责人完成邮箱验证与注册，自动获得 `super_admin`；随后核对其角色和后台访问。
3. 执行 `npm run verify:preprod`。共享状态的检查串行运行；失败按[维护手册](maintenance-regression.md)分类处理。
4. 执行 `npm run deploy:staging -- --apply-migrations`；核实构建产物 `build/server/wrangler.json` 中的 Worker、D1、R2、域名和 noindex 设置均属于 staging。
5. 执行 `npm run smoke:staging`，然后检查 TLS、robots/noindex、匿名权限、角色图片及素材、八个精选链接及其图标、空作品和讨论列表、桌面及移动端页面。验证码实际到达邮箱须单独记录，不能由 DNS 检查代替。

GitHub Actions 见[部署说明](github-actions-deployment.md)。推送 main 前同步 staging environment 的 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`WRANGLER_CONFIG_JSONC` secrets 和 `SMOKE_BASE_URL=https://staging.viprpg.org` variable，避免后续 CI 恢复旧资源绑定。staging environment 配置优先于同名仓库配置，不改变 production。

## 回退

切换到新资源时保留旧 D1/R2 和原 Wrangler 配置。Worker 版本回退需同时核对该版本绑定的数据库 schema、bucket 和域名；单独回退代码不能保证与数据兼容。不要删除旧资源来清理一次发布，也不要把旧开发数据合并进新种子库。
