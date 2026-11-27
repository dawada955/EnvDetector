# 换境看看

一个面向用户的单次网络路径自测页。用户点击一次后，浏览器并行检查本站 HTTPS 出口、WebRTC/STUN 候选、随机 DNS 查询，以及可读取的浏览器环境，最后在同一页汇总。

## 检查范围

- Pages Function 从 Cloudflare 边缘读取访客 IP、ASN/网络组织、国家/地区、TLS 元数据、HTTP 协议及连接往返时间。它只代表本次访问本站的路径。
- 浏览器通过 STUN 收集 WebRTC 的公网候选地址，再与本站 HTTPS 出口按 IP 地址族比较。STUN 连接由 Google STUN 服务接收；该服务可以看到发送过来的网络地址。
- DNS 探针使用 DNSLeak.dev 的一次性随机域名。浏览器发起解析后，页面经本站 Function 请求结果；DNSLeak.dev 会看到查询解析器地址。其隐私说明称测试结果在内存保留最多 10 分钟，并记录不含访客地址的聚合统计。
- 本站不会为检测写入 D1、Cookie、localStorage 或 IndexedDB，也不会创建持久化访客档案。API 响应使用 `Cache-Control: no-store`。检测结果只留在当前页面内存中。
- 缺少、被拦截或超时的探测结果显示为“未获取/未知”，不解释为检测通过。不同 IP 只表示路径不一致，不能单凭它确认 VPN 故障。
- 仅检查本页可读取的浏览器信息和网络请求；不读其他网站账号或存储、设备文件、MAC、定位、摄像头或麦克风。不会检测浏览器外的其他应用。

## Cloudflare Pages 部署

Pages Functions 随 Git 部署，需要仓库根目录的 `functions/` 和 `src/`。项目的静态输出目录为 `public`，无需构建命令，也不再需要 D1 绑定。

1. 在 Cloudflare **Workers & Pages** 中连接 GitHub 仓库。
2. Framework preset 选 `None`，Build command 留空，Build output directory 填 `public`，Root directory 为仓库根目录。
3. 确认生产分支设为 `main`。提交到 `main` 后，Cloudflare Pages 会自动部署。
4. 等部署完成后打开项目的生产域名。主域名指向生产部署；哈希子域名是固定版本的部署预览地址。

不需要 D1 数据库。之前创建的 D1 若还有其他用途可继续保留；本版本不再访问它。

## 本机开发

需要 Node.js 18 或更新版本：

```sh
npm start
```

打开 http://localhost:3000。非 Cloudflare 环境不会信任伪造的 `CF-Connecting-IP` 请求头，因此本站出口 IP 显示未获取；浏览器 STUN 和 DNS 检测需要联网访问对应探针。

测试：

```sh
npm test
```

可选 Chrome 冒烟测试（不访问第三方 STUN/DNS 服务；对它们使用模拟响应）：

```sh
node scripts/browser-smoke.js
```

可通过 `CHROME` 环境变量指定 Chrome 可执行文件路径。
