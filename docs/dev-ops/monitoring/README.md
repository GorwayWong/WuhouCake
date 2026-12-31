# 生产指标采集

## 单机运行

IP 部署复用现有每五分钟的 `backup-with-status-owner.sh status` 任务。脚本依赖系统 Python 标准库、Docker、系统 CA 和 logger，无需安装时序库、采集器或消息服务。发布时同步更新 [备份状态脚本](../compose/backup-ip-database.py)、管理页和后端。先更新后端，避免旧版读取未知告警代码。保留备份目录和原有状态文件属主处理。

每轮检查五个 `wuhou-ip` 容器、回环 HTTPS 首页、在用证书和应用指标。证书剩余不足 48 小时提示续期。相邻采样间隔不超过 15 分钟且应用未重启时，按累计值差量判断以下异常。

- 写入类 API 至少 3 次 5xx。
- 至少 20 次实时推送请求，且 429 与 503 合计超过 5%。
- 登录限流至少 5 次。

管理员在「服务器情况」查看，采集脚本发现故障和恢复时分别写入 `backup_alert` 和 `backup_recovered`。在服务器执行 `sudo journalctl -t wuhou-backup --since today` 查看。新启动首轮仅建立计数基线。缺失样本、计数回退及应用重启期间保留已有业务告警，直到新一对有效采样能确认是否恢复。证书无法验读时保留此前的临期提醒。

后端每次读取时独立检查摘要时间 `observedAt` 和运行探测时间 `runtime.sample`（Unix 秒）。摘要满 15 分钟显示「状态不可确认」。摘要仍有效，但运行探测时间缺失、无效、超前超过 30 秒或已满 15 分钟时，页面提示 `PROBE_STALE`，同时保留磁盘、备份及已有告警。单独更新备份摘要不会延长探测有效期。单机探针不能检查公网链路，整机停机时无法主动发信，未启用手机通知。

SSE 通过 `wuhou_sse_refusals_total` 按账号限制、全局限制和关闭中分类，`wuhou_sse_ended_total` 按结束原因分类。用同期 `wuhou_sse_lifetime_seconds_total` 增量除以结束总量增量估算平均持续秒数。发送失败可能来自网络中断，不能据此推断丢单。

后台标签页暂停发起连接和重试，并设置 30 秒定时器中止已有连接。后台休眠可能推迟定时器执行。浏览器触发 `pagehide` 时立即中止连接，恢复前台后按服务端的 `Retry-After` 继续等待或重连。同一账号连接上限为 6 条，整站上限为 24 条。

## 网关巡检与处置

将 [gateway-health.py](../compose/gateway-health.py) 安装到 `/srv/wuhou/`，由 root 管理，使用已有的 `maintenance/` 目录。该脚本只读检查服务，不重启、不重载、不修改限额。它与五分钟一次的备份状态采集相互独立。主机需安装 curl，使用 cgroup v2。先手动运行并核对输出文件。

```sh
sudo /usr/bin/python3 -IB /srv/wuhou/gateway-health.py 8.163.112.40
sudo cat /srv/wuhou/maintenance/gateway-health.json
sudo journalctl -t wuhou-gateway --since today
```

生产主机的 `/etc/cron.d/wuhou-gateway-health` 使用以下内容。迁移时将参数改为证书对应的公网 IP。探测始终连接本机 443，保留证书校验和站点 Host。

```cron
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
* * * * * root /usr/bin/python3 -IB /srv/wuhou/gateway-health.py 8.163.112.40 >/dev/null 2>&1
```

每分钟验证 HTTPS 首页及 8080 后端就绪状态。连接超时、连接失败或空响应时隔 2 秒重试，总共最多 3 次。证书和首页内容错误立即记录。对同一次网关启动的相邻样本，内存触顶同时出现 I/O 压力或大量文件页重读时记录 `reclaim_stall`。还会检查宿主可用内存低于 128 MiB、连续两次匿名内存至少 56 MiB、单周期触顶至少 100 次、OOM 终止和限额低于 96 MiB。告警变化与恢复写入主机日志。巡检文件超过 3 分钟未更新时检查 cron、容器与日志。主机日志需要另接外部通知渠道才能主动通知值班人员。

1. 公网失败时先对照本机 HTTPS、后端就绪和外部网络。仅有内存占用高、单次超时或推送断开时，避免中断正常请求。
2. 若网关降回 64 MiB、后端正常且出现持续回收，检查宿主余量后可在线恢复 `sudo docker update --memory 96m wuhou-ip-gateway-1`。同时核对生产 `compose.yml` 和下一次发布的配置。确认触顶计数停止增长，并复测首页、JS、CSS 和登录前接口。
3. 活跃配置调整优先使用部署目录中的 `sudo ./reload-ip-gateway.sh`。若本机持续超时，先排除证书、网络、后台发布、续期及主机资源耗尽，核对业务在途操作。只有在影响范围和授权都明确时，才考虑单独重启网关。重启会中断连接，付款和下单等写请求应先核对结果。

## 可选外部采集

将 [scrape.yml](scrape.yml) 合并到已有的外部 Prometheus 配置。用可信运维采集器执行以下只读命令，将输出通过私网 HTTPS 和采集凭据分别提供给 `/app` 与 `/worker` 两个采集路径。IP 部署在服务器 Compose 目录执行命令。标准部署追加 `--env-file` 和对应 app Compose 的 `-f` 参数。采集服务要保留抓取错误状态，抓取间隔可用 30 秒。

```sh
docker compose exec -T app wget -qO- http://127.0.0.1:8080/actuator/prometheus
docker compose exec -T image-worker wget -qO- http://127.0.0.1:8091/metrics
```

只有应用容器回环地址可访问 Actuator 指标。业务网关仅代理 `/api/`；Worker 端口留在受信任的 Compose 网络。采集器使用已有的授权运维通道，避免将 Docker socket、Docker API、Actuator 或 Worker 端口直接提供给外部采集机。Compose 清单无需运行监控容器。

| 指标 | 用途 |
| --- | --- |
| `jvm_memory_*`、`tomcat_*`、`hikaricp_connections_*` | JVM 内存、Tomcat 线程、连接池与等待 |
| `http_server_requests_seconds_bucket` | 应用端 HTTP 延迟分布。分别用 `histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{job="wuhou-app"}[5m])))` 和 0.99 计算 P95/P99 |
| `wuhou_uploads_active`、`wuhou_uploads_{succeeded,rejected,failed}_total` | 活跃量按 order/package 上传通道统计。结果计数按 `kind` 区分 `order`、`package`、`public_submission`、`staff_submission`。rejected 包含上传准入 BUSY 和 4xx，failed 包含处理阶段 5xx 及中断 |
| `wuhou_submission_images_staged`、`wuhou_submission_images_staged_bytes`、`wuhou_submission_images_staged_expired` | 每轮清理后采集数据库暂存总张数、逻辑字节数和已过期张数。多实例共用同一数据库时，用各实例的最大值观察容量 |
| `wuhou_submission_images_cleanup_{deleted,failed}_total` | 累计删除的图片张数和失败的维护轮次。每轮最多删除 500 张，调度间隔为上轮结束后 10 分钟 |
| `wuhou_image_worker_active`、`wuhou_image_worker_{admitted,rejected,success,invalid_input,failed,timeout}_total` | Worker 并发和准入。已准入请求各计一次成功、无效输入、内部故障或超时。忙碌单独计为准入拒绝 |
| `wuhou_files_{active,rejected_total}`、`wuhou_exports_{requests,timeouts}_total` | 图片下载和导出准入。导出生成期限或文件传输期限超时各计一次，客户端断开单独处理 |
| `wuhou_sse_connections`、`wuhou_sse_queue_overflows_total` | 活动 SSE 连接和队列溢出 |
| `wuhou_temp_{used,free,reserved,capacity}_bytes`、`wuhou_temp_{cleanup_failures,rejections}_total` | 文件系统已用、可用空间，以及应用已预留、预算和失败次数。读取失败时磁盘值为 -1 |

[alerts.yml](alerts.yml) 是外部 Prometheus 规则示例。OOM 规则使用既有 cAdvisor 兼容采集的 `container_oom_events_total` 和 Compose 服务标签，告警后关联 Docker 容器状态的 `.State.OOMKilled` 与 `oom` 事件。若现有容器采集使用其他指标，按实际名称调整该规则。采集规则只使用固定业务类别、框架路径模板和服务标签。

临时存储告警适用于默认目录和可选专用盘。空闲不足 128 MiB 或读取失败时保留原低空间告警。近 5 分钟内准入拒绝计数增加时单独告警。单次导出需预留 768 MiB，外加 64 MiB 空闲保护和活动预留，因此磁盘余量高于 128 MiB 时也可能发生拒绝。Worker 告警覆盖目标抓取失败或消失，以及 10 分钟内至少 3 次内部故障或超时。发布时配套更新 Worker 和告警配置。实际发出通知需要外部 Prometheus 采集并加载规则，以及 Alertmanager 或现有告警投递服务。可用 `promtool test rules docs/dev-ops/monitoring/alerts.test.yml` 验证规则。

## 主应用探测

把 [blackbox.yml](blackbox.yml) 的公网 API 和首页模块合并至私网 Blackbox Exporter，并移除原 `wuhou_ready` 模块和对应凭据挂载。更新 [scrape.yml](scrape.yml) 中的公网 API、首页、私有采集器和探测器地址。首页探针校验 HTTPS 和前端入口模块标记，发布脚本另行核对静态文件。Prometheus 直接通过 HTTPS 和采集凭据抓取私有采集器的 `/ready`。将 [就绪采集脚本](../compose/probe-ip-readiness.sh) 放到 IP 部署目录，由采集器在受认证的 `/ready` 执行。响应使用 Prometheus 文本格式，禁用缓存，并且接口不接受探测地址参数。

```sh
./probe-ip-readiness.sh
```

脚本检查应用容器内固定的 readiness 地址，覆盖 PostgreSQL 和 Redis。任一依赖不可用、应用未就绪或探测不可达时输出 `wuhou_app_ready 0`。采集器执行失败时返回非 2xx。容器存活检查使用 liveness。日常备份告警由主机任务汇总到「服务器情况」及 `wuhou-backup` 系统日志，见[备份与恢复](../backup-recovery.md)。

将 `WuhouAppScrapeUnavailable` 和 `WuhouAppProbeUnavailable` 路由到现有 Alertmanager 通知通道并启用恢复通知。预发布依次模拟应用停止、数据库停止和网关不可达，每次确认对应探测失败、持续 2 分钟后触发以及恢复后的通知，再进行下一项。缺失也会触发告警，因此安装时先启用探测目标再加载规则。

员工登录的两个并发名额由 `wuhou_login_active` 暴露，`wuhou_login_rejected_total` 记录因满载返回 `LOGIN_BUSY` 的次数。结合登录延迟和 JVM 堆占用检查高峰容量。
