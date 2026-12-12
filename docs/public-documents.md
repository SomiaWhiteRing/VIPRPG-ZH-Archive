# 全站页面渲染

Hono 为页面、API 和下载提供统一入口。Astro 的服务端入口打包到同一个 Worker，使用已有 D1 查询和公开文档快照。无须额外的 Worker、域名、数据库或发布任务。

## 匿名阅读页

下表适用于同源、匿名、无授权头、非 iframe 的 GET 文档请求。这些页面仅为需要在浏览器中运行的区域加载 React。

| 路径 | 页面生成 | 浏览器交互 |
| --- | --- | --- |
| `/about`、`/login`、`/register`、`/forgot-password` | 构建时按语言和显式语言选择生成 HTML，允许 `lang`。带 `next`、验证码或反馈参数的请求使用下文的应用布局 | 关于页正文无须水合，账号表单复用原控件和提交接口 |
| `/`、`/explore` | 无查询时由公开文档服务检查版本，按需生成 Astro 首页 | 最近作品、推荐和话题只输出 HTML，随机作品和 Android 横幅独立加载 |
| `/games/:id`、`/characters/:id`、`/creators/:id` | 匿名规范地址由公开文档服务先查可见性和版本，命中时直接读 R2，失效时重新生成 | 作品角色与关联列表、作者资料和署名只输出 HTML。作品操作、角色选项卡、素材和评论使用 React |
| `/characters` | 无查询时复用公开文档快照 | React 处理虚拟列表和筛选 |
| `/creators`、`/catalogs`、`/resources` | 无查询时由 Hono 读取当前公开数据并交给 Astro | 作者和目录列表直接输出 HTML，资源下载使用 React |

页面仍经过原有的站点抓取策略和预生产索引控制。分析上下文在响应发出前按请求填写。Astro 页内的跨页面链接由浏览器加载目标文档，React Router 应用内导航仍可复用同一套视图。勿将用户会话、权限、私有作品或运行时绑定直接传给带 `client:*` 指令的组件，传入的属性会写进 HTML。

## 交互页面和登录态

其余页面统一由 `documents/pages/application.astro` 输出 HTML，包括登录态、带参数的页面、后台、个人中心、上传、论坛、嵌入页和播放器的站点外框。网页游戏运行时及 Android 离线入口仍使用各自的资源协议。React Router 以库模式提供嵌套路由匹配、数据加载、导航和未保存内容保护。项目已移除 Framework Mode 的构建插件、路由类型生成和文档入口。

- `app/routes.ts` 同时提供服务端与浏览器的路由 ID。每个 ID 对应 `app/<id>.tsx` 视图和可选的 `app/<id>.server.ts` 数据模块。新增页面时沿用 `page` 和 `layout` 命名。视图只以类型导入引用服务端模块。
- `app/.server/application.server.ts` 在请求进入交互页面时加载。它用当前请求的上下文运行匹配的 loader 或 action，处理重定向、错误状态与 Set-Cookie。受保护的 loader 和 action 分别鉴权。下载和导出保持原响应体。
- `app/documents/application.tsx` 按路由加载组件。初次请求输出完整 HTML，浏览器恢复当前匹配的 React 组件。后续导航把需要更新的 loader 合并到同一条 `.data` 请求，作品筛选优先使用客户端目录。首屏和导航用 devalue 传输视图数据，保留 Map 等类型。不要传递未筛选的账户记录、凭据或数据库绑定。
- 作品、标签、角色作品、作者作品、用户时间线和用户评论仍可返回构建期生成的匿名筛选页外壳。带身份的访问独立生成页面。公开文档快照继续通过可见性和版本检查后读取。命中快照、静态页和 API 请求不必初始化全站页面的 loader。

## 构建与验证

`scripts/app.mjs` 为构建、预览和部署依次运行 Astro 和 Vite 构建。Astro 写入 `.astro/site`，Vite 的 Cloudflare 插件将渲染入口和预生成的多语言 HTML 打入 Worker。构建脚本将带内容指纹的浏览器文件复制到 `build/client/_astro`。原始模板目录不公开。保持两部分来自同一次构建，避免引用上个版本的资源。

使用与预览服务器相同的 `APP_ORIGIN` 和具备 `PUBLIC_READ_MODELS` 绑定的本地环境检查公开文档。检查 `Server-Timing` 中的 `astro;desc=static`、`astro;desc=index`、`astro;desc=detail` 或 `astro;desc=application`。对快照路径再检查 `public-document` 的 MISS 和 HIT。浏览器检查应覆盖语言、交互加载、表单跳转、跨页返回和资源响应。比较性能时分别统计主 Worker、公开文档 DO、静态资源传输和实际交互耗时。

构建时生成的 HTML 仍由 Hono 按语言、身份和请求参数选择，主 Worker 仍会收到这些页面请求。构建耗时、传输大小和 Server-Timing 都不能直接换算为 Cloudflare 计费 CPU 时间。
