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
node netplay-party-server.mjs ticket member01 543 play
node netplay-party-server.mjs ticket member02 543 play 3
node netplay-party-server.mjs ticket reader01 543 read
node netplay-party-server.mjs
```

把 `play` 输出的路径接在服务地址后传给对应成员的 `netplayEndpoint`。成员需选择房间 543。票据限定来源、作品、房号和用途，十分钟内可以建立连接或重连。需要长时重连时在可信宿主侧刷新入口。已建立的连接不会因票据自然到期而退出。持有票据者可在有效期内复用，禁止公开嵌入游戏包或写入访问日志。

可设置 `KAI_PARTY_ORIGIN`、`KAI_PARTY_PORT`、`KAI_PARTY_CAPACITY` 和 `KAI_PARTY_DB`，默认分别为上面的页面来源、8790、每房 32 个操作席及 32 个观众席、`~/.kai-party/world.sqlite`。外部页面必须使用明确的 HTTPS 来源，服务前需自行配置 HTTPS/WSS 反向代理，禁用访客，并移除包含票据的请求路径日志。一次只运行一个写入进程。

## 配置持久地图

1. 将 `KAI_PARTY_OWNER` 设为可信制作者的账号，给该账号单独签发 `play` 票据。第一次进空房时，用模式 2 建房，各端使用相同的最低和最高人数（WorldDemo 默认 2 和 0）。进入分区，执行 `arena` 并等答复成功。此账号成为这个世界的建图者，后来的房主不能改写世界配置。再按[地图教程](netplay-party-world.md)声明怪物、宝箱与时钟。
2. 非本机来源未指定建图账号时，服务拒绝初始化新世界。本机测试省略该项时由首个成功配置的签名房主建图。修改环境变量不会转移已保存世界的归属。验证配置后给其他玩家签发该房间的入口。上例 member02 末尾的 3 是队号，省略为未分队。签名限制作品、房号和账号，持久数据按规则版本分开。每个要开放的规则版本都应先完成初始化。访客只能用来测试基础功能。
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
