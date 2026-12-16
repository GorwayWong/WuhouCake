# 审计暂缓事项

## 2026-12-17 复核

下文保留最初的风险记录。当前实现和验收入口如下。

| 编号 | 处理与边界 |
| --- | --- |
| ORD-02 | [制作提醒](docs/product-scope.md#师傅待制作查询)使用分页摘要。未请求摘要的旧调用方仍可读取完整明细。 |
| SVC-02、FE-06 | [填单图片及二维码](docs/customer-entry.md#二维码与图片的异常恢复)共用图片读取上限，重置结果不明时只补读当前码。 |
| FE-02、FE-07 | [下载与断网恢复](docs/order-query-filters.md#下载与断网恢复)限制无进度等待，离线写操作不排队到重连后提交。 |
| FE-04 | [浏览器认证](docs/identity.md#浏览器认证)核对退出请求的会话标识。已打开的旧页面需要刷新才能带上该标识。 |
| OPS-001 | [IP 部署](docs/dev-ops/ip-deployment.md#客户填单来源限流)固定可信网关地址，其他来源不信任转发头。同一公网出口的顾客仍共用该出口的限额。 |

自动化验收见[测试指南](docs/testing.md#浏览器回归)。

## 2026-12-02 · 基线 `66a06d7`

以下为 2026-12-02 对 `66a06d7` 的第 1 轮审计记录。位置指向审计时的源码。容量风险来自数据读取方式和部署预算，未在生产执行压测。

| ID / 分级 | 触发路径、根因与影响 | 待决定的行为及验证 |
| --- | --- | --- |
| ORD-02 · P1 · 可用性 | 在制作提醒中展开今日或逾期订单，页面会定期补读。每页最多 20 单，但每单仍包含商品完整规格和近期备注。长规格、长备注随商品数累积，增加请求内存和传输量。见 `frontend/src/ProductionReminders.tsx:25` 和 `WuhouCake-order/src/main/java/org/xaspire/WuhouCake/order/application/service/OrderQueryService.java:78、226`。 | 确认是否允许卡片请求精简投影，或为原详情约定超限响应。验证卡片摘要、数量、排序、长备注以及原详情调用方仍可取得约定字段。 |
| SVC-02 · P1 · 可用性 | 客户预览与员工审核填单图片时，仓储将整张图片读入字节数组。这两个入口未计入订单与套餐共用的下载名额，多人同时预览大图会增加堆和请求线程占用。见 `WuhouCake-order/src/main/java/org/xaspire/WuhouCake/order/adapter/web/PublicOrderEntryController.java:42`、同目录 `CustomerSubmissionController.java:31`、`WuhouCake-order/src/main/java/org/xaspire/WuhouCake/order/infrastructure/persistence/repository/PostgresSubmissionImages.java:110`、`WuhouCake-bootstrap/src/main/java/org/xaspire/WuhouCake/bootstrap/security/FileDownloadAdmissionFilter.java:17`。 | 确认这两类预览能否在拥塞时返回 503 与 `IMAGE_DOWNLOAD_BUSY`。若共享下载名额，验证正常预览和断线后的名额归还。 |
| FE-02 · P1 · 稳定性 | 经营报表和订单文件下载等待响应头或文件体时，页面持有导航锁。连接若一直挂起，下载和页面内导航均无法结束。见 `frontend/src/AdminOrders.tsx:96`、`frontend/src/OrderExports.tsx:15`、`frontend/src/exportFiles.ts:38、49` 和 `frontend/src/App.tsx:309`。 | 文件下载已有合法慢传场景。须确定是否允许主动取消，或约定无进度多久后终止。验收应覆盖持续慢传、完全挂起、取消及导航恢复。 |
| FE-04 · P1 · 会话一致性 | 同一浏览器在新标签页换班后，旧页仍可能显示上一员工。此时在旧页退出，服务端依据浏览器共享的刷新 Cookie 注销新会话。见 `frontend/src/api.ts:209`、`WuhouCake-identity/src/main/java/org/xaspire/WuhouCake/identity/adapter/web/IdentityController.java:47` 和 `WuhouCake-identity/src/main/java/org/xaspire/WuhouCake/identity/application/service/IdentityService.java:104`。 | 确认退出应针对标签页显示的会话还是浏览器当前会话。若按标签页处理，需约定会话标识不符时的响应和 Cookie 清理方式，并用两个合成账号验证换班。 |

## 2026-12-02 · 基线 `af44e83`

| ID / 分级 | 触发路径、根因与影响 | 待决定的行为及验证 |
| --- | --- | --- |
| OPS-001 · P1 · 可用性 | 仓库 IP Compose 的 app 未接入可信代理地址。按此配置经 Caddy 访问时，不同客户共用网关地址的提交限额，可能同时收到 429。见 `docs/dev-ops/compose/docker-compose-ip.yml:59`、`docs/dev-ops/compose/Caddyfile.ip:63`、`WuhouCake-bootstrap/src/main/java/org/xaspire/WuhouCake/bootstrap/security/CustomerEntryProtection.java:31、58`。生产是否另有覆盖配置尚未核实。 | 确认生产网关能否持有稳定且仅属于它的地址，再决定可信代理配置。验证不同来源独立计数，未经信任的直连请求仍按实际来源计数。 |
| FE-06 · P1 · 稳定性 | 填单二维码的生成、停用和重置持有工作台导航锁。写请求挂起或失败后的补读暂停时，锁一直保留。重置已生效但响应丢失时，再次重置会使刚生成的码失效。见 `frontend/src/CustomerSubmissions.tsx:88、94、98`。 | 明确核对不到当前码时展示什么，以及何时允许再次重置。验证响应丢失后原码、新码和已分享链接的有效性。 |
| FE-07 · P1 · 数据一致性 | 浏览器离线时从缓存详情登记付款，或在员工录单页提交，默认在线模式会先暂停写操作。页面保持忙碌，网络恢复后自动执行，此前 HTTP 请求期限尚未开始。见 `frontend/src/main.tsx:10`、`frontend/src/OrderDetail.tsx:612`、`frontend/src/App.tsx:435、443`。 | 确认是否允许重连后自动执行，或应让员工重新确认付款和建单。验收离线、重连及取消后的实际写入次数。 |
