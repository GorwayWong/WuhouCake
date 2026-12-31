# 无域名公网 IP 部署

## 当前实例

2026-11-30 起，生产入口为 [https://8.163.112.40](https://8.163.112.40)，部署目录为 `/srv/wuhou`，Compose 项目名为 `wuhou-ip`。使用 `wuhou` 登录并通过 `sudo` 管理服务。新机的日志、备份任务与迁移验收记录见[新机交接](server-migration-20261130.md)。

2026-11-30 21:21（北京时间）核实，生产主机为 `iZ7xv6u968rx8eobajs6n0Z`，运行 Ubuntu 24.04.2 LTS，2 核、1,613 MiB 内存，40 GiB 系统盘当时可用约 27 GiB。网关监听公网 80/443，应用端口 8080 绑定回环地址。应用、图片服务、PostgreSQL、Redis 均为 healthy，应用就绪检查返回 `UP`，公网 HTTPS 首页返回 200。Docker 与 cron 正在运行，生产备份、备份状态采集和证书续期由 `/etc/cron.d/wuhou-production` 调度。

运维 Mac 使用 `ssh wuhou-prod` 登录生产机，执行 `sudo -n /usr/local/sbin/wuhou-inspect status` 查看服务。测试机为 `47.106.168.39`，部署目录为 `/home/tago-deploy/wuhou`。两台主机的 Compose 项目都叫 `wuhou-ip`，启停前应核对 SSH 目标和部署目录。

## 原服务器部署记录

测试机 `47.106.168.39` 的午逅服务与三项运维定时任务已于 2026-11-30 21:22（北京时间）停止，数据卷保留。停机记录和原任务位置见[迁移交接中的原机材料](server-migration-20261130.md#原机材料)。

2026-11-01 部署于 `47.106.168.39`，访问入口为 `https://47.106.168.39`，HTTP 自动跳转到 HTTPS。使用 Let's Encrypt 的 IP 证书，不需要配置域名。IP 证书有效期约六天，必须保持 80 端口可达并正常执行续期。

部署目录为 `/home/tago-deploy/wuhou`，Compose 项目名为 `wuhou-ip`。前后端来自部署时的当前工作区，包含已有未提交的业务修改。未迁移本机业务数据库，线上为独立的新数据库。旧 TAGO 环境保持停止，其卷、证书和恢复资料保留。

在部署目录执行下列命令核对实际运行的应用和网关前端。镜像标签与发布目录记录各自的源码提交，前端可能独立发布。

```bash
docker compose images app image-worker
docker inspect -f '{{range .Mounts}}{{if eq .Destination "/srv"}}{{.Source}}{{end}}{{end}}' "$(docker compose ps -q gateway)"
```

配置来源为 [Compose](compose/docker-compose-ip.yml)、[Caddy 配置](compose/Caddyfile.ip)、[证书续期脚本](compose/renew-ip-certificate.sh)和[数据库备份脚本](compose/backup-ip-database.sh)。服务器的 `compose.yml` 对应仓库 Compose 文件；`.env` 包含随机数据库密码、运行 UID/GID、发布目录和镜像名，权限为 `600`，不纳入版本控制。当前网关复用服务器已有 Caddy 2.10.2 镜像，并创建独立的 Wuhou 容器。

应用使用 `prod` profile，保留 Secure Cookie 和 CSRF 校验。客户填单 origin 为 `https://47.106.168.39`。Caddy 配置 `default_sni`，兼容直接访问 IP 时不发送 SNI 的客户端；API 与前端同源，Caddy 根据事件流响应头即时转发 SSE。公网仅发布 80/443；后端 8080 绑定回环地址，数据库和 Redis 不发布宿主机端口。

生产主机为 2 核、1,613 MiB，无交换分区。IP 部署限制 app 为 640 MiB / 1.5 CPU / 160 PIDs，图片端为 288 MiB / 1 CPU / 64 PIDs，PostgreSQL、Redis 和网关分别为 256、96 和 96 MiB。常驻容器上限合计 1,376 MiB，名义余量 237 MiB。Certbot 运行时合计 1,568 MiB，执行续期前检查宿主机可用内存，避免与大批量导出或发布重叠。PostgreSQL、Redis 参数与标准生产 Compose 一致。

网关使用 gzip，订单推送流跳过压缩。容器的 96 MiB 上限包括文件页和内核开销。Compose 中的 `GOMEMLIMIT=40MiB` 是 Go 运行时软目标，新建网关容器时生效。在线调整容器限额和 Caddy 热重载均不会修改已有进程的环境变量。

配置校验和证书重载统一通过 [reload-ip-gateway.sh](compose/reload-ip-gateway.sh) 执行。脚本按当前网关容器选择镜像、只读挂载和回环管理接口，临时维护容器有独立的 96 MiB 上限。Certbot 退出后才启动维护容器。将该脚本与续期脚本一同安装到部署目录。网关巡检和故障处理见[生产指标采集](monitoring/README.md#网关巡检与处置)。

在部署目录的 `.env` 将 `COMPOSE_FILE` 设为当前环境唯一的文件清单。使用冒号分隔，从 `compose.yml` 开始，按顺序追加已启用的覆盖文件：

```dotenv
# 此例同时启用专用临时盘和 PITR。只列出实际启用的覆盖文件。
COMPOSE_FILE=compose.yml:docker-compose-scratch.yml:docker-compose-pitr.yml
```

默认临时目录无需附加文件。启用[专用临时盘](README.md#专用临时盘)时，预检 ext4/XFS，设置 `APP_SCRATCH_HOST_DIR`，将 [覆盖文件](compose/docker-compose-scratch.yml) 放到部署目录并追加到清单。挂载根目录由 `APP_UID:APP_GID` 所有，权限为 `0700`。启用 PITR 时按 [PITR 手册](pitr-ip.md) 在同一清单末尾追加对应文件。

将 [发布脚本](compose/deploy-ip.sh) 放在部署目录，与 `compose.yml` 和 `.env` 同级。脚本依赖 Python 3.11 或更新版本、Docker Compose 和 curl，PITR 预检另需 Linux 的 `findmnt`。首次升级前从正在使用的容器取得项目、卷和集群标识：

```sh
container=$(docker compose ps -q postgres)
docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$container"
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$container"
docker compose exec -T -u postgres postgres psql -XAt -U wuhou -d wuhou \
  -c 'SELECT system_identifier FROM pg_control_system()'
```

按顺序写入部署目录 `.env` 的 `DEPLOY_POSTGRES_PROJECT`、`DEPLOY_POSTGRES_VOLUME` 和 `DEPLOY_POSTGRES_SYSTEM_IDENTIFIER`。Compose 将原数据卷作为外部卷使用。预检取得本地镜像，以只读方式检查卷内的 PostgreSQL 版本和集群标识。缺卷、空卷、项目或标识不符时，命令在重建前停止。新装空实例须先按独立的初始化流程建立 PostgreSQL 并登记实际集群标识，再使用发布脚本。

```sh
./deploy-ip.sh --check
./deploy-ip.sh --release "$candidate_image" "$candidate_release_dir"
# 已启用 PITR 的环境在更新后执行。
./backup-ip-pitr.sh check
```

正式发布前，将候选镜像加载到本机，把候选静态产物放在新的绝对发布目录下的 `dist/`。保留当前运行版的 `.env`、镜像和发布目录。脚本先核对当前容器及数据库，探测当前 HTTPS 产物，再生成已验证的发布前备份。随后先切换应用和图片端并验证应用 readiness，再切换网关，验证 HTTPS 首页、入口脚本和样式的内容。检查使用公网 IP 的 HTTPS 证书和宿主机信任链。通过后原子登记候选镜像 ID 和目录，结果写入 `maintenance/release-last.json`。

### 客户填单来源限流

[IP Compose](compose/docker-compose-ip.yml) 的 `entry` 网络只连接网关和应用。网关固定在 `192.168.245.2`，应用只信任该地址转发的客户来源。宿主机桥接地址为 `192.168.245.1`，动态分配范围为 `192.168.245.8/29`。数据库、Redis 和图片端仍在原默认网络，应用通过该网络访问它们。不要把整个容器网段加入可信代理。

首次采用该网络时单独维护 Compose 配置。先确认主机、容器和内网路由不占用 `192.168.245.0/28`。有冲突时须一并调整子网、动态地址池、桥接地址和网关固定地址。配置中的 YAML 锚点让可信地址与网关地址保持一致。

1. 在无在途写请求的维护窗口验证 `./deploy-ip.sh --check` 和备份，保留旧的 `compose.yml`。使用现有镜像和前端目录，先运行 `docker compose -f docker-compose-ip.yml config --quiet` 检查候选文件，保留已启用的覆盖文件。
2. 换入新 `compose.yml`，执行 `docker compose up -d --no-deps --pull never --wait --wait-timeout 180 app`，确认应用就绪，再以同样命令启动 `gateway`。这两步只重建应用和网关。检查 `docker compose ps`、HTTPS 首页、`/api/auth/csrf`、应用就绪和 `./deploy-ip.sh --check`。确认网关在 `entry` 上的地址与应用的 `CUSTOMER_ENTRY_TRUSTED_PROXIES` 一致。
3. 维护失败时恢复旧 `compose.yml`，用相同命令依次恢复应用和网关并复检。不要删除数据库、缓存或卷。维护成功且运行容器配置与 Compose 一致后，按常规流程发布应用版本。

### V48 提醒清理索引

首次从 V47 升级时，Flyway 在 `order_inbox` 上创建 [按写入时间排序的索引](../../WuhouCake-order/src/main/resources/db/migration/V48__order_inbox_expiry.sql)。建索引期间该表的写入会等待，安排在低峰期发布，先确认发布前备份成功。新旧镜像的迁移文件不同，`--rollback-safe` 不能自动回退到 V47。若发布失败，保留发布记录，按下文的失败恢复流程处理，优先使用包含 V48 的修复镜像前滚。

发布后核对索引可用，再确认 [运行探测](monitoring/README.md) 已随备份脚本更新。每次读取服务器情况都会检查探测时间，首轮采样前可能显示 `PROBE_STALE`。

```sh
docker compose exec -T -u postgres postgres psql -XAt -U wuhou -d wuhou \
  -c "SELECT indisvalid FROM pg_index WHERE indexrelid = 'public.order_inbox_expiry'::regclass"
```

预期返回 `t`。

### 员工建单协议升级

员工手工建单 `POST /api/orders` 需要 `X-Wuhou-Order-Submission: 3`。旧页面的有效建单请求返回 `503 ORDER_CREATE_CLIENT_UPDATE_REQUIRED`，此前的待确认记录可刷新后按原幂等键恢复。直接调用接口的脚本也需发送该请求头。

发布、完整预检及普通启动均核对前端入口和应用镜像的建单协议。两端均无声明时，`--check` 会提示该组合可作为首次升级基线，普通启动会拒绝。首次发布使用配套产物。已在隔离环境验证旧版能读取候选版写入的数据时，可用 `--rollback-safe`。若上一版两项产物均未声明协议，且迁移文件、数据库历史及旧版配置校验通过，只在网关切换开始前允许回退。发布记录会在执行网关切换前写入 `gatewaySwitchStarted: true`。首次升级记录为 true 或阶段未知时，前滚到保留协议门禁的版本。

### V39 历史填单迁移

有存量填单的数据库须提供 V37 启用新版指纹时的绝对分界。先用当时的部署日志及配置核实原始 Flyway 数据库会话时区，再使用该历史时区解释 V37 的 `flyway_schema_history.installed_on`。例如，经核实原会话使用 `Asia/Shanghai` 时，用 `installed_on AT TIME ZONE 'Asia/Shanghai'` 转为绝对时间，再记录为带 `Z` 或 UTC 偏移的 ISO 8601 时间。分界前按旧指纹重试，分界及其后使用文本尺寸指纹。缺少可靠分界时停止升级，先核实证据。

通过应用的 `spring.flyway.init-sqls` 在 Flyway 连接上设置 `wuhou.submission_v37_cutover` 和 `wuhou.submission_v37_source_timezone`。V39 用后者解释成功的 V37 安装记录，并要求与提供的绝对时间完全相同，包括小数秒。可通过 app 的 `SPRING_APPLICATION_JSON` 传入下列配置。示例值仅用于说明格式。已有 JSON 配置或 Flyway 初始化 SQL 时须合并配置。

```yaml
services:
  app:
    environment:
      SPRING_APPLICATION_JSON: >-
        {"spring":{"flyway":{"init-sqls":[
          "SET wuhou.submission_v37_source_timezone TO 'Asia/Shanghai';",
          "SET wuhou.submission_v37_cutover TO '2026-01-01T00:00:00Z';"
        ]}}}
```

先使用备份在独立数据库演练，检查 V39 成功、填单总数及原文不变、版本按分界归类。空库无需这两项参数。存在存量填单时，参数缺失、格式无效或分界与历史记录不符，都会触发事务回滚并保留原有标记。

### 失败发布的恢复

V40 在有效订单上建立取货日和出品时间索引。普通建索引会阻塞订单写入；先在接近实际规模的库上测量迁移耗时，确认能在当前数据库超时和启动窗口内完成，再安排低峰切换前后端。旧内测页面需刷新以使用按天汇总的日历接口。

只有在隔离环境验证过上一版能读取候选版写入的业务数据后，正式发布才可加 `--rollback-safe`。如果候选失败，脚本停止候选发布服务，核对两版 Flyway 迁移文件、发布前后数据库集群标识和 Flyway 历史，并检查上一版镜像与配置。条件满足时切回上一版并重新探测。即使服务已恢复，候选发布仍返回失败，回执标记为 `rolled-back`。

首次发布多渠道付款时，安排在无人录单的时段。切换前请店员保存正在填写的草稿或完成提交，再关闭录单页。切换后先刷新遗留标签页，再开始录单。新版会在原浏览器中恢复已保存的旧草稿、图片及待确认提交。旧详情页仍可查看订单、登记单渠道付款，遇到多渠道订单时按提示刷新。

已发布多渠道前端后，发布脚本会在备份前拒绝换回旧录单页。首次启用多渠道前端时，若在网关切换前失败，仍按原有条件判断能否回退；一旦开始切换网关，故障恢复须使用兼容新版草稿库的前端。

带套餐图的录单页另外声明 `wuhou-package-image-submission-protocol=3+package-images`。导入快照的录单页还声明 `wuhou-package-import-submission-protocol=3+package-imports`。完整预检、普通启动和发布均核对订单模块 JAR 内的对应协议。候选缺少 V45–V47 中任何已应用的迁移时，脚本拒绝启动旧镜像。首次上线套餐快照按下文停写。恢复后端服务时，镜像须支持迁移后的图片宽高及快照表结构。

发布前同步本版 `deploy-ip.sh`。录单页用 `wuhou-creation-draft-db-version=3` 声明它支持的浏览器草稿库版本。脚本核实运行中的基线页面后登记其版本，在开始切换网关前将候选页面的版本原子写入 `maintenance/frontend-draft-db-version.json`，只保留该站点可能已提供给浏览器的最高版本。普通启动遇到相同版本时，先同步记录所在目录，再按需启动 PostgreSQL 核对付款迁移。更高版本在付款检查通过后、启动网关前登记。完整预检仅读取该记录。

候选应用在网关切换前失败时，仍可按原条件回退。网关开始切换后，若上一版读不了已登记的草稿版本，就保留 `manual-recovery` 记录并使用兼容前端恢复。归档 `release-pending.json` 时保留独立的版本文件。例如已登记 v3 后，发布、完整预检及普通启动都会拒绝 v2，支持 v3 的前端可以继续恢复。备份或迁移部署目录时一同保留最高版本，浏览器草稿不会随服务器数据库恢复而降级。首次为已有站点引入本版脚本时，若尚无该记录，应先核实曾对外提供的前端版本，使用兼容产物初始化。

新版前端入口声明 `wuhou-payment-methods=1`。完整预检、普通启动、发布及恢复会核对前端和镜像，该声明要求订单模块包含 V44。对已登记、已初始化且尚无业务对象的数据库，完整预检和普通首次启动允许 Flyway 建表。发布回退仍须核实完整、成功的迁移历史。数据库成功应用 V44 后，脚本拒绝启动缺少多渠道付款迁移的应用镜像。旧镜像需要查询数据库历史。数据库停机时，完整预检提示先单独执行 `./deploy-ip.sh postgres`；普通启动会先启动登记的数据库，核验成功后再启动应用。故障时使用支持多渠道的应用版本前滚修复；如必须恢复迁移前的数据状态，按[整库恢复流程](backup-recovery.md)处理。

若回退条件不满足、回退探测失败或发布中断，先保留 `maintenance/release-pending.json`，核对当前容器、`.env`、数据库迁移历史和发布期间的写入。

- 首次协议升级失败且明确停在网关切换前时，先在隔离环境确认旧版能读取当前数据，再在部署目录执行 `./deploy-ip.sh --recover-previous`。命令核对发布前记录的镜像、旧网关、前端文件、配置和 Flyway 历史，再启动旧应用和图片端。验证就绪与旧网关后登记 `rolled-back` 并清除待处理记录。
- 记录缺少恢复凭据、现场不匹配或首次升级阶段无法确认时，保留记录并前滚到配套的协议版本。先在隔离库验证选定镜像能使用当前 schema 和数据，再登记镜像与静态目录、归档待处理记录，执行 `./deploy-ip.sh` 并复检工作台。需要恢复数据库时按[备份与恢复手册](backup-recovery.md)在隔离库验收并清点发布后的写入，生产切换单独审批。

两种模式共用容器内 `/tmp/wuhoucake-app` 和应用预算。Caddy 分别限制订单图片正文 6 MiB 与套餐正文 65 MiB，并拒绝公网 Actuator。采集入口和告警规则见[生产监控](monitoring/README.md)。

`prod` 应用需要 `IMAGE_WORKER_URL=http://image-worker:8091/process`。应用可在图片端未就绪或重启时启动和提供无图操作。部署须使用配套的 app、图片端镜像与 Compose 配置。完整发布会等待容器健康检查，再从 app 容器内验证 readiness，包括 PostgreSQL 和 Redis。app 的 liveness 和 readiness 独立于图片端。

套餐和订单图片上传分别允许一个请求解析 Multipart，竞争同一个解码槽。Caddy 2.10.2 为套餐 multipart 单独提供 90 秒请求体读取期限，浏览器对带附件的套餐保存等待最多 150 秒。套餐入口超额时立即返回 `503 IMAGE_PROCESSING_BUSY`。订单入口保留两个等待位，每个最多等 2 秒。套餐按顺序解码，整批处理期限 30 秒，每次调用最多 12 秒且不得超过剩余批次时间。输入和输出都受大小限制，超时或解码失败时尚未进入套餐写事务。

图片端以只读文件系统和 16 MiB tmpfs 运行。子 JVM 可在异常退出后重新启动处理下一张图。子进程强杀后两秒仍存活或临时文件无法清理时，监督进程退出，容器由 `restart: unless-stopped` 恢复。若健康检查持续失败，检查 tmpfs、容器退出状态、cgroup OOM 与网络。运行时监控和预发布压测步骤见专项报告。

### 套餐快照迁移停写

在部署目录操作，保持 `app`、`image-worker`、`gateway` 运行。请店员先保存正在编辑的草稿；切换完成后刷新旧录单页。暂停经宿主机 `127.0.0.1:8080` 直连写套餐的脚本（如有）。

1. 备份宿主机的 `gateway/Caddyfile`，在其 `handle /api/*` 块内、`reverse_proxy` 之前临时加入以下两条指令。目录挂载会让网关重建后继续使用同一规则。

   ```caddyfile
   @packageWrites {
       path /api/order-packages /api/order-packages/*
       method POST PUT PATCH DELETE
   }
   respond @packageWrites `{"success":false,"code":"PACKAGE_MAINTENANCE","message":"套餐正在维护，请稍后重试。"}` 503
   ```

2. 校验并加载规则，再用无凭据的探测请求确认响应为 503 且错误码为 `PACKAGE_MAINTENANCE`。新版页面遇到首次拦截时保留输入，提示稍后重试。之前丢过回执的操作继续用原请求键核对。仍在运行的旧页面沿用原有的结果核对流程。校验或加载失败时先恢复原配置、核对网关状态。静态页面和应用 readiness 仍用于发布基线探测。

   ```bash
   ./reload-ip-gateway.sh
   site_ip=$(docker compose exec -T gateway printenv PUBLIC_IP)
   curl --noproxy '*' --connect-to "$site_ip:443:127.0.0.1:443" -i -X POST "https://$site_ip/api/order-packages/maintenance-probe/imports"
   ```

3. 等切换前的录入、上传请求完成。以下命令从旧应用读取所有在途 HTTP 写请求数量。读数大于零时稍后再查；抓取失败或没有指标时暂停发布。确认读数为零且直连脚本已停后，执行现有的 `./deploy-ip.sh --release "$candidate_image" "$candidate_release_dir"`。

   ```bash
   set -o pipefail
   docker compose exec -T app wget -qO- http://127.0.0.1:8080/actuator/prometheus |
     awk '/^http_server_requests_active_seconds_bucket\{/ && /le="\+Inf"/ {
       seen=1; if (/method="(POST|PUT|PATCH|DELETE)"/) active += $NF
     } END { if (!seen) exit 2; print "在途写请求:", active+0; exit (active != 0) }'
   ```

4. 发布成功并登记候选版本后，从 `gateway/Caddyfile` 移除第 1 步的匹配器和响应指令，重复第 2 步的校验和重载，恢复直连脚本，执行[带图创建、换图和旧草稿建单冒烟](../verification/2026-12-04-package-import-handoff.md#上线交接)。发布失败时保留停写规则，按上文恢复兼容版本后再开放。

## 日常操作

使用服务器部署账号执行：

```bash
cd /home/tago-deploy/wuhou
docker compose ps
docker compose logs --tail 100 app
docker compose restart app
```

身份密钥存放于 `keys/`，数据库和 Redis 分别使用 `wuhou-ip_postgres-data`、`wuhou-ip_redis-data` 卷；订单图片同订单数据一起保存在 PostgreSQL。不要执行带 `--volumes` 的清理命令。

管理员工号为 `0001`，临时密码通过受限凭据文件交付，首次登录需修改。员工由店长在员工管理中创建。初始化和管理员密码恢复遵循 [Prod 管理员运维](admin-prod.md)，运维目录为当前部署目录下的 `admin-ops/`，容器运行 UID/GID 使用 `.env` 中的值。

## 证书与备份

生产每天北京时间 03:35 备份到本机，备份失败、漏跑与磁盘告警显示在管理员「服务器情况」并写入主机日志。保留和恢复步骤见[单机单盘备份与恢复](backup-recovery.md)。异机、异盘和[时间点恢复](pitr-ip.md)为可选项。

证书续期的目标排程为每天北京时间 03:00，使用生产主机的 `/etc/cron.d/wuhou-production` 调度。Certbot 成功更新证书后写入待重载标记。Caddy 重载成功后清除标记，失败则保留至下次检查重试。检查日志位于 `maintenance/renew.log`。

```cron
0 3 * * * root /usr/bin/flock -n /srv/wuhou/maintenance/cert-renew.lock /srv/wuhou/renew-ip-certificate.sh >> /srv/wuhou/maintenance/renew.log 2>&1
```

```bash
cd /srv/wuhou
./renew-ip-certificate.sh
docker compose run --rm -T certbot renew --dry-run --no-random-sleep-on-renew
```

请由运维方妥善保管 `letsencrypt/`、`keys/`、`.env`、数据库卷和备份文件。

## 单机 SSH 防护

生产机保留原有 SSH 密钥和密码登录。UFW 入站默认拒绝，放行 TCP 22、80、443。Docker 发布端口要单独核对，业务应用只绑定回环，数据库和 Redis 不发布端口。Fail2ban 使用 systemd 日志，配置文件为 `/etc/fail2ban/jail.d/90-wuhou.local`。SSH 同一来源 600 秒内计满 8 次失败后封禁 900 秒，不影响工作台工号限流。

用 `sudo ufw status verbose`、`sudo fail2ban-client status sshd` 和 `sudo sshd -T` 核对运行状态。变更前保留现有连接，确认备用登录入口可用，放行管理端口后用独立会话验证。共享出口误封时可通过云控制台核对并解除对应来源的临时封禁。
