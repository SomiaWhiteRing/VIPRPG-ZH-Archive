# Kai 独立联机服务

适合单个作品的局域测试或自建房间。服务只监听 `127.0.0.1`，不连接站点数据库或香港中继。它负责对局输入转发、回合裁决、共享数值、[地图与离线时钟](netplay-party-world.md)和[异步玩法](netplay-party-async.md)。专用服按作者声明的规则处理移动、攻击、奖励和复活。原生地图事件仍在每位玩家的 Kai 里运行。

## 本机启动

使用 Node.js 24 和 `ws` 8。将联机模块和测试复制到独立目录，避免修改站点依赖。以下命令在仓库根目录的 Bash 中运行。

```sh
mkdir -p ~/.kai-party/server
cp scripts/netplay-party*.mjs ~/.kai-party/server/
cd ~/.kai-party/server
npm install --no-save --no-package-lock ws@8
node --test netplay-party*.test.mjs
KAI_PARTY_GUESTS=1 node netplay-party-server.mjs
```

从 `http://127.0.0.1:3000` 打开测试页面。将 Kai Web 的 `netplayEndpoint` 设为 `http://127.0.0.1:8790/api/netplay/v1/1/`。保留末尾斜线，Worker 会追加房号和多人握手参数。访客模式仅用于可信本地测试，任意本地程序都可以模拟浏览器来源。

## 指定作品和成员

默认禁用访客。独立服务只接受一个作品和一个精确的网页来源。下面的测试密钥仅在当前终端有效，正式运行时由服务管理器保管独立密钥。不要复用站点密钥。

```sh
export KAI_PARTY_WORK=51
export KAI_PARTY_OWNER=member01
export KAI_PARTY_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
node netplay-party-server.mjs ticket member01 543 build 0 8
node netplay-party-server.mjs ticket member02 543 play 3 8
node netplay-party-server.mjs ticket reader01 543 read 0 8
node netplay-party-server.mjs
```

最后两项依次是队号、规则版本。上面给建图者发建图票，给三队的玩家发参赛票，给只读者发读取票。把各自输出的路径接在服务地址后传给对应成员的 `netplayEndpoint`。成员需选择房间 543。票据限定来源、作品、房号、用途、账号、队号和规则版本，十分钟内可以建立连接或重连。需要长时重连时在可信宿主侧刷新入口。已建立的连接不会因票据自然到期而退出。首次创建世界时还要检查有效期。票据到期后用原地址自动重连会失败。持有票据者可在有效期内复用，禁止公开嵌入游戏包或写入访问日志。

可设置 `KAI_PARTY_ORIGIN`、`KAI_PARTY_PORT`、`KAI_PARTY_CAPACITY` 和 `KAI_PARTY_DB`，默认分别为上面的页面来源、8790、每房 32 个操作席及 32 个观众席、`~/.kai-party/world.sqlite`。外部页面必须使用明确的 HTTPS 来源，服务前需自行配置 HTTPS/WSS 反向代理，禁用访客，并移除包含票据的请求路径日志。一次只运行一个写入进程。

## 版本与迁移

签票语法为 `ticket 账号 房号 用途 队号 规则版本`。每张票只给一位成员。未在游戏里填写规则版本时用 1。对非本地来源必须给出版本，也可设置 `KAI_PARTY_RULES` 作默认值。签发时显式给出的版本优先。

旧票没有版本时，外部入口仅允许进入运营方明确指定的默认版本。未设置默认版本则重新签票。本机开发环境可以沿用无版本的普通票。任何无版本票都不能创建持久世界。新旧票都要检查来源、房号、时效和用途。游戏仍用原来的变量和注释。

## 配置持久地图

1. 将 `KAI_PARTY_OWNER` 设为可信制作者的账号，给该账号单独签发绑定版本的 `build` 票据。第一次进空房时，用模式 2 建房，各端使用相同的最低和最高人数（WorldDemo 默认 2 和 0）。进入分区，执行 `arena` 并等答复成功。此账号成为这个世界的建图者，后来的房主不能改写世界配置。再按[地图教程](netplay-party-world.md)声明怪物、宝箱与时钟。
2. 本地和外部独立服务都要求指定建图账号。只有该账号的建图票可创建新持久世界。旧世界仍由原建图者维护。普通玩家用同一作品、房号和规则版本的 `play` 票。`read` 票只能读取共享整数。每作品最多 128 个持久世界，每房默认最多 4 个版本。`KAI_PARTY_ROOM_VERSIONS` 可设为 1～128。调低上限只限制新增。
3. 由宿主设置连接地址和票据。作者在游戏里只填变量和 `@netplay` 注释。需保留持久进度时，固定账号、作品号、房号、规则版本与数据库路径。停服备份前先等进程正常退出。

## 持久共享与异步读取

`mode=2` 的共享整数、已声明的世界、奖励和异步记录写入 SQLite。作品、房号和规则版本共同决定数据范围，复用同一范围会读回历史值。共享整数每组最多 256 个非零键，每库最多 65536 条共享整数。写入 0 即清除。只有预期值与当前值相同时才提交，冲突返回当前值。重启后不会恢复房间连接、玩家坐标、普通对局录像或地图事件。

用 `read` 或 `play` 的完整入口作为 `base`，在授权页面读取房间 543、规则版本 8 的键 9。读取不要求玩家在线，缺失键返回 0。

```js
const response = await fetch(new URL("543/shared?rules=8&key=9", base));
if (!response.ok) throw new Error("读取失败");
const {value} = await response.json();
```

`read` 票据只能读取该房间的共享整数。所有有操作权限的成员都可发起条件写入，作品仍须额外实现奖励归属、凭证验证等敏感规则。

同源浏览器发出的普通 GET 可能没有 Origin。反向代理须保留原始 Host 和来自浏览器的 Sec-Fetch-Site、Sec-Fetch-Mode，HTTPS 入口必须以实际协议覆盖 X-Forwarded-Proto，不能直接转发客户端提供的值。没有 Origin 时仅接受有有效票据、主机和端口匹配、浏览器标明同源且模式为 cors 或 same-origin 的读取请求。WebSocket 仍要求精确匹配 Origin。不要把授权地址写入日志。

## 房间容量和回退

- 作品人数上限填 0 时仍受服务配额限制。先用 4 人测试，再增加到 8、16、32 人。观众、旧客户端、其他房间和上一局回放都会占用资源。
- 每个连接、房间和共享服务池按消息数和 UTF-8 载荷计量。超出可恢复的缓冲范围会断开连接，不能靠跳过输入或奖励来追赶。嵌入服务调用 `metrics()` 可以查看收发量、载荷、限流、准入拒绝、当前回放和预留的字节数，不输出账号和票据。
- 独立服可用 `KAI_PARTY_ROOM_PACKETS` 和 `KAI_PARTY_ROOM_BYTES` 限制单房每秒出站消息数和字节数，默认 100000 和 8388608。`KAI_PARTY_POOL_PACKETS` 和 `KAI_PARTY_POOL_BYTES` 控制整个服务池，默认 256000 和 20971520。均为正整数，允许两秒的突发。观众最多使用单房预算的四分之一。上限是保护值，不代表目标主机实测容量。开局按每秒 60 帧再加三成余量估算，回滚按不能合包的情况预留。
- 比赛开始前预留 216000 帧，实际按 512 帧分块分配。32 人约占 6.59 MiB。共享池默认有 32 MiB 输入记录预算，另算连接和普通运行内存。结算释放未用预留，旧回放在最后一位读者离开且房间不再引用时释放。已有比赛的直播观众也要先检查余量。
- 双方协商后，锁步按完整帧广播。回滚每攒到 16 条、完整帧到齐或约 2 毫秒就发送。计时器受事件循环影响。`KAI_PARTY_ROLLBACK_BATCH=0` 单独关闭回滚批量，`KAI_PARTY_BATCH=0` 关闭两者。旧端继续接收逐条输入。
- 社交模式按分区给新玩家发送快照，每页不超过 8 KiB。名单变动只重排已协商客户端的玩家席号。`KAI_PARTY_SNAPSHOTS=0` 可回到旧的地图广播路径。切换前先等对局结束，再重启独立服务。开关不放宽票据验证，也不会改写存档。

## 在本机复测

将两个仓库放在相邻目录，归档站安装 `ws`，在 Kai 仓库执行下列命令。参数依次为归档站路径、模式、玩家数、观众数、秒数、房间数、每秒帧数。

```sh
node tools/netplay-party-load.mjs ../VIPRPG-ZH-Archive 0 32 4 60 1 60
node tools/netplay-party-load.mjs ../VIPRPG-ZH-Archive 1 8 2 60 4 78
```

只连接本机临时端口，运行 Kai 的网页联机脚本和归档站的房间逻辑，检查每个席位的按键、结算和录像。计时包含本机客户端调度，不覆盖游戏渲染、跨网延迟或公网带宽。
