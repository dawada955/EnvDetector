# 换境看看

一个用于比较浏览器环境变化的轻量测试站。生产部署使用 Cloudflare Pages Functions 接收请求、使用 D1 保存测试记录；不需要本机安装 cloudflared、启动反向隧道或单独查询 ipify。

## 使用流程

1. 首页点击「开始检查」，记录本站看到的原环境。
2. 复制检测链接，在切换后的浏览器环境打开。
3. 结果页自动比较会话、本站存储标记、浏览器特征和 Pages 收到的公网 IP。

## 检查范围

- 浏览器提交 UA、语言、时区、屏幕、硬件、Canvas 和 WebGL 等可读取特征。
- 公网 IP 由 Pages Function 从 Cloudflare 提供的 `CF-Connecting-IP` 请求头读取，不信任浏览器提交的 IP 字段；同时比较 Cloudflare 提供的 ASN/运营商、国家/地区和部分 TLS 握手摘要。
- Cloudflare 接入点、连接往返延迟、HTTP 协议和 IP 归属时区作为诊断信息展示，不计入可疑度；缺失的网络元数据不计分。
- 只检查本站会话、本站 localStorage / IndexedDB 标记及本页可读取的浏览器信息；不读取其他网站账号或存储，也不读取系统 DNS、MAC、定位、文件、摄像头或麦克风。
- 这项服务经 Cloudflare 边缘接收请求，可取得该平台提供的网络元数据与部分 TLS 摘要；拿不到访客的原始网络数据包或完整 TLS 指纹，也不代表其他网站的识别结果。
- 基线和会话记录有效期为 30 天；收到新的检测请求时清理已过期记录。检测链接可查看对应基线，请勿公开分享。

可疑度是辅助判断。相同 IP 或浏览器特征不证明是同一用户；缺失项不计分。

## Cloudflare Pages 部署教程

Pages Functions 需要和静态文件一起部署。请用 Git 集成或 Wrangler 部署；Cloudflare Pages 的直接上传不支持 Functions。[Functions 部署说明](https://developers.cloudflare.com/pages/functions/get-started/)

### 1. 将项目推送到 GitHub

把项目根目录中的 `public/`、`functions/`、`src/` 和 `schema.sql` 一并提交。`functions/api/check.js` 是 `/api/check` 接口入口，`src/pages-check.mjs` 是处理逻辑。不要提交 `data/state.json`、测试截图或 `.tools/` 下的文件。

### 2. 创建 Pages 项目

在 Cloudflare 控制台打开 **Workers & Pages**，选择创建 Pages 项目并连接 GitHub 仓库。构建设置如下：

- Framework preset：None
- Build command：留空
- Build output directory：`public`
- Root directory：仓库根目录

保存后先完成一次部署。Pages 会发布 `public/` 静态页面，并从仓库根目录加载 `functions/` 路由。

### 3. 创建 D1 数据库

在控制台 **Workers & Pages → D1** 创建数据库，例如命名为 `huanjing-kankan`。打开数据库的 Console，把项目根目录 `schema.sql` 中的 SQL 全部执行一次，建立基线和会话表。

### 4. 绑定 D1

打开 Pages 项目 **Settings → Functions → D1 database bindings**，添加绑定：

- Variable name：`DB`
- D1 database：选择刚创建的数据库

保存设置后重新部署，让 Function 使用新的绑定。预览环境若要单独测试，也要为 Preview 配置 D1 绑定。

### 5. 验证

打开 Pages 分配的 `*.pages.dev` 地址，开始一次测试并复制链接；在另一浏览器环境打开链接，确认结果自动显示且网络项显示本站收到的 IP。若接口提示「服务端数据库尚未绑定」，检查 D1 变量名是否为 `DB`，然后重新部署。

## 本机开发

需要 Node.js 18 或更新版本。运行 `npm start` 后打开 http://localhost:3000。此本地 Node 服务使用 `data/state.json`，仅用于前端和接口开发；未经过 Cloudflare Pages 的请求不会有可信的访客 IP，因此公网 IP 项会显示未获取。生产部署请按上面的 Pages 步骤配置 D1。

运行测试：

```sh
npm test
```

启动本机服务后，可运行 Chrome 冒烟测试：

```sh
node scripts/browser-smoke.js
```

可通过 `CHROME` 环境变量指定 Chrome 可执行文件路径。浏览器截图保存在 `data/`。
