# 换境看看

一键生成检测链接，在新浏览器或新网络中打开后，自动比较两次环境特征，并汇报 VPN、WebRTC 和 DNS 路径线索。结果只用于本次比对，不建立访客档案。

## 检测方式

- 首次点击会把本站收到的网络信息和本页可读取的浏览器特征写进链接片段。片段不会随网页请求发送给本站服务器；打开链接后，网页在当前浏览器内完成比对。
- 身份关联可疑度按可比较特征估算。IP 相同只表示两次访问本站的出口地址相同；特征相似不等于确认是同一人。
- 结果页的 VPN / 代理线索包含 IP 情报标记，以及 WebRTC/STUN 与本站 HTTPS 出口的路径差异。DNS 检查会列出响应随机查询的解析器。不同路径提示风险，但不会证明 VPN 故障，也不能追溯 VPN 前的真实 IP。
- 本站不写入 D1、Cookie、localStorage 或 IndexedDB。基线随链接携带，因此收到链接的人可以查看或转发其中的基线信息。
- 页面不读取其他网站账号或存储、设备文件、MAC、定位、摄像头或麦克风；也不检测浏览器外的其他应用。
- WebRTC 检查连接 Google STUN；DNS 随机查询由 DNSLeak.dev 观察。结果页会把当前出口 IP 发送给 proxycheck.io 查询 VPN/代理线索；该服务未返回结果时，页面仍展示 WebRTC 与 DNS 线索。

## VPN 情报查询

VPN/代理检查由 proxycheck.io 服务端执行，不需要初始配置。该服务对未注册调用者有每日查询上限；也可以在 Cloudflare Pages 项目设置 `PROXYCHECK_API_KEY` Secret 以提高免费额度。未配置密钥、额度不足或服务不可用时，结果显示“暂不可用”，不会当成未使用 VPN。

接口说明：<https://proxycheck.io/api/>

## Cloudflare Pages 部署

Pages Functions 随 Git 部署，需要仓库根目录的 `functions/` 和 `src/`。静态输出目录为 `public`，无需构建命令，也不需要 D1 绑定。

1. 在 Cloudflare **Workers & Pages** 中连接 GitHub 仓库。
2. Framework preset 选 `None`，Build command 留空，Build output directory 填 `public`，Root directory 为仓库根目录。
3. 确认生产分支为 `main`。推送到 `main` 后，Cloudflare Pages 会自动部署。
4. 可选配置 `PROXYCHECK_API_KEY`，提高 VPN/代理查询额度；不配置时也会使用服务提供的未注册免费额度。

## 本机开发

需要 Node.js 18 或更新版本：

```sh
npm start
```

打开 <http://localhost:3000>。本地服务不会信任伪造的 `CF-Connecting-IP` 请求头，所以本站出口 IP 和 IP 情报可能显示未获取。浏览器 STUN 和 DNS 检查需要联网访问对应探针。

测试：

```sh
npm test
node scripts/browser-smoke.js
```

浏览器冒烟测试需要 Chrome；它会模拟 DNS 探针响应并关闭 WebRTC 连接。
