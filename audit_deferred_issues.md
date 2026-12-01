# 审计暂缓事项

以下为 2026-12-02 对 `66a06d7` 的第 1 轮审计记录。位置指向审计时的源码。容量风险来自数据读取方式和部署预算，未在生产执行压测。

| ID / 分级 | 触发路径、根因与影响 | 待决定的行为及验证 |
| --- | --- | --- |
| ORD-02 · P1 · 可用性 | 在制作提醒中展开今日或逾期订单，页面会定期补读。每页最多 20 单，但每单仍包含商品完整规格和近期备注。长规格、长备注随商品数累积，增加请求内存和传输量。见 `frontend/src/ProductionReminders.tsx:25` 和 `WuhouCake-order/src/main/java/org/xaspire/WuhouCake/order/application/service/OrderQueryService.java:78、226`。 | 确认是否允许卡片请求精简投影，或为原详情约定超限响应。验证卡片摘要、数量、排序、长备注以及原详情调用方仍可取得约定字段。 |
| SVC-02 · P1 · 可用性 | 客户预览与员工审核填单图片时，仓储将整张图片读入字节数组。这两个入口未计入订单与套餐共用的下载名额，多人同时预览大图会增加堆和请求线程占用。见 `WuhouCake-order/src/main/java/org/xaspire/WuhouCake/order/adapter/web/PublicOrderEntryController.java:42`、同目录 `CustomerSubmissionController.java:31`、`WuhouCake-order/src/main/java/org/xaspire/WuhouCake/order/infrastructure/persistence/repository/PostgresSubmissionImages.java:110`、`WuhouCake-bootstrap/src/main/java/org/xaspire/WuhouCake/bootstrap/security/FileDownloadAdmissionFilter.java:17`。 | 确认这两类预览能否在拥塞时返回 503 与 `IMAGE_DOWNLOAD_BUSY`。若共享下载名额，验证正常预览和断线后的名额归还。 |
| FE-02 · P1 · 稳定性 | 经营报表和订单文件下载等待响应头或文件体时，页面持有导航锁。连接若一直挂起，下载和页面内导航均无法结束。见 `frontend/src/AdminOrders.tsx:96`、`frontend/src/OrderExports.tsx:15`、`frontend/src/exportFiles.ts:38、49` 和 `frontend/src/App.tsx:309`。 | 文件下载已有合法慢传场景。须确定是否允许主动取消，或约定无进度多久后终止。验收应覆盖持续慢传、完全挂起、取消及导航恢复。 |
| FE-04 · P1 · 会话一致性 | 同一浏览器在新标签页换班后，旧页仍可能显示上一员工。此时在旧页退出，服务端依据浏览器共享的刷新 Cookie 注销新会话。见 `frontend/src/api.ts:209`、`WuhouCake-identity/src/main/java/org/xaspire/WuhouCake/identity/adapter/web/IdentityController.java:47` 和 `WuhouCake-identity/src/main/java/org/xaspire/WuhouCake/identity/application/service/IdentityService.java:104`。 | 确认退出应针对标签页显示的会话还是浏览器当前会话。若按标签页处理，需约定会话标识不符时的响应和 Cookie 清理方式，并用两个合成账号验证换班。 |
