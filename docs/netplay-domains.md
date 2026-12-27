# 按玩法接入 Kai 联机

使用支持第二版注释的 Kai、对应中继和同一规则版本的作品。制作者的原生事件示例可从 SP 页的「指令的设置」和「接口参考」进入。
单独更新教程、中继或网页运行包均不会自动启用另外两项。旧双人及 party 连接继续使用原有握手。
旧项目的 SQLite 表和数据保留，新版使用独立表，不隐式搬迁余额、领取记录和排行榜。

## 选择环境

|场景|同一时间的范围|服务|
|---|---|---|
|锁步或回滚|本机一场，观战与回看也占用模拟|Windows 局域网或 Web，直播、回看和可选直连限 Web|
|牌桌|每个客户端一桌，按桌上成员轮换|Windows 局域网或 Web|
|同行|一个频道，外观按区，机关按频道|Windows 局域网或 Web|
|临时建图和临时世界|建图者预留草稿，发布后按房号与版本访问|配套 Web 中继|
|持久世界和队伍副本|按作品、世界、规则版，队伍按授权分配实例|独立服务|
|留言、榜单和幽灵|按作品、板号或赛道及版本，账号来自票据|独立服务，幽灵采样与逐帧播放在 Web 本机|

同号的旧房间、新比赛、牌桌和频道互相隔离。牌桌和异步记录可与同行或世界并行。
站内按联机空间隔离。请勿给不应该互通的作品分配同一空间。
站内上传会检查真实的建房、加入、观看、建图和异步网络入口。单纯查询、设置或采样不会启用联机。
同一归档共用扫描预算。预算用尽时保留未判定状态。

## 让独立服务接受新版指令

按[独立服务手册](netplay-party-server.md)准备 Node.js 24、ws 8 和全部 netplay-party 模块。
保留同源限制，带上 WebSocket 升级参数和查询串。每个作品使用独立数据库、密钥和服务进程。
以下命令只在可信的本机签发测试路径。输出含身份凭据，不能放进游戏文件、公开日志或分享链接。

```sh
export KAI_PARTY_WORK=51
export KAI_PARTY_OWNER=member01
export KAI_PARTY_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
node netplay-party-server.mjs access member01 '[{"scope":"realm","id":752,"rules":1,"build":true}]'
node netplay-party-server.mjs access member02 '[{"scope":"realm","id":752,"rules":1},{"scope":"records","id":1}]' 3
node netplay-party-server.mjs access member03 '[{"scope":"map","id":108,"rules":1},{"scope":"table","id":23,"rules":1},{"scope":"records","id":1}]'
node netplay-party-server.mjs access member04 '[{"scope":"lock","id":438,"rules":1},{"scope":"roll","id":438,"rules":1}]'
node netplay-party-server.mjs
```

将对应路径接到本地服务地址后交给该账号的 netplayEndpoint，末尾保留斜线。
路径十分钟内允许建立新连接。每个实际玩家都要签发自己的路径。已建立的连接不因此自动退出。
正式接入由可信宿主调用 `issueAccess(env, user, targets, team)`，只加入确有权限的目标。
一个路径可列 1～16 个目标。每种范围和编号只能出现一次，编号取 1～999999，队号为 0 表示未组队。
旧 ticket 不授予新版的具名权限。签名入口沿用既有 Web 同源和来源检查。

- lock、roll、map、table 和 realm 指定编号及规则版。未授权的房间、版本或用途被拒绝。
- 持久建图只允许指定的 KAI_PARTY_OWNER 持有对应版本的 build 权限。普通入场不会创建世界。
- records 固定 id 为 1，不写 rules。该权限覆盖这个作品的记录服务，板号、词库版本、榜号、赛季与赛道仍须在命令里给出。
- 记录权限不是可信成绩证明。榜单适合娱乐用途。队伍身份与个人身份都必须由宿主核对。

## 按负载限流

- 单进程默认每房 32 名，KAI_PARTY_CAPACITY 配置范围为 1～512。上限只用于准入，不能当作实测承诺。
  先按锁步 2～8 人、回滚 2～4 人、桌上 2～6 人、世界同区 4～8 人试跑。单独预留观众开销。
- 锁步按完整帧合并，回滚允许提前输入。观战、追赶和回放计入流量。房间和池同时限制包数与字节。
  KAI_PARTY_ROOM_PACKETS、KAI_PARTY_ROOM_BYTES、KAI_PARTY_POOL_PACKETS、KAI_PARTY_POOL_BYTES 可按机器调整。
- 同行按区合并位姿。位置变化时从 5～10 Hz 试起。不要每帧发指令查库。地图消息仅用于可丢弃的提示。
- 每个持久世界只允许声明的共享键。团队箱、个人箱和全局箱分别按队伍、账号和区域或模板计一次。
  新旧世界共用每作品 128 个、每房默认 4 个版本的预算。空世界按时间补算，无逐秒落盘。
- 牌桌按动作更新。限时 0 表示不限时。手动裁决依赖桌主，不能防止桌主作弊。
- 每版每板最多 256 条留言，每账号每板 16 条。每榜每季最多 1024 人。每版每赛道最多 128 条轨迹。
  单条最多 3600 点，每批 40 点。写入、总记录数及每账号份额另受服务限额约束。
- 写请求返回 −11 时先查原回执。内存记录每连接最多 128 份，最多 2048 个会话，最后一次写入后约 60 秒过期。
  回执可能因容量或重启提前丢失。不可将查不到理解为未执行。持久领取以数据库和余额为准。

## 复测

在两个相邻的源码目录运行。压力脚本只访问本机，使用临时数据。联机中继与独立服务需另按实际机器和带宽测试。

```sh
node --test scripts/netplay-party*.test.mjs
node --import tsx --test scripts/netplay-party-scan.test.ts
cd ../EasyRPG-Player-Kai
node tools/netplay-domains-test.mjs ../VIPRPG-ZH-Archive
node tools/netplay-realms-load.mjs ../VIPRPG-ZH-Archive 75
node tools/netplay-records-load.mjs ../VIPRPG-ZH-Archive 128
KAI_NETPLAY_V2=1 node tools/netplay-party-load.mjs ../VIPRPG-ZH-Archive 0 32 4 300 1 60
KAI_NETPLAY_V2=1 node tools/netplay-party-load.mjs ../VIPRPG-ZH-Archive 1 32 4 300 1 60
```

一次本机回环实测，单房 32 名玩家和 4 名观众各跑 300 秒，每秒 60 帧。
锁步和回滚各核对 18000 帧，完整收齐输入的 P95 分别为 6.03 和 5.89 毫秒。
各有 190 和 206 帧超过一个 60 Hz 帧周期。测试不含渲染、实际公网延迟与网页事件重算。
32 人每秒移动 5 次、每组 75 秒，单区与四区的发送量分别为每秒 5288 和 1448 包，含心跳。
四区的出站应用数据从每秒 337167 字节降到 89732 字节。各组 12000 步均完成。
