# 午逅生产服务器迁移交接

2026-11-30 已从原机迁移到 [午逅新入口](https://8.163.112.40/)。新机使用 Ubuntu 24.04、部署账号 `wuhou`、目录 `/srv/wuhou` 和 Compose 项目 `wuhou-ip`。公网 HTTP 跳转到 HTTPS。门店使用新地址登录，并从新站复制客户填单链接、更新二维码。

## 新机验收与日常运维

2026-11-30 21:21（北京时间）复核生产主机 `iZ7xv6u968rx8eobajs6n0Z`，系统为 Ubuntu 24.04.2 LTS，2 核、1,613 MiB 内存、40 GiB 系统盘，当时可用约 27 GiB。五个服务均在运行，应用就绪检查返回 `UP`；Docker 和 cron 已启动。以下业务数量为迁移验收时的快照。

- 原机已由维护者确认弃用。迁移期间只读导出业务库，导出前后的 18 张表内容摘要、行数和 3 条序列状态相同。新机恢复后逐项一致，包含 15 个账号、17 条岗位关联、4 个套餐、7 张套餐图片、4 个填单入口和 445 条审计记录。清理后的正式订单为 0 单。两份已清理填单保留防重回执。
- Redis 从本次迁移的快照载入 33 个键，新机已启用 AOF，并验证启动后的键数和写入状态。新机数据库恢复材料位于 `/home/wuhou/migration/cutover.1IQCFqrw`，`final.dump` 为上线使用的数据库副本，`before-cleanup.dump` 为清理前恢复点。
- 同目录下的 `history.tar` 共 6,012,385,280 字节，新机按原机清单复算 SHA-256 已通过。历史订单备份、旧发布和运维记录单独保存在该归档中。
- 已签发匹配新 IP 的证书。公网首页与脚本、样式均与发布文件一致，CSRF 接口返回 200，未登录的管理订单查询返回 401。数据库、Redis、应用和图片服务健康，网关已对外提供服务。
- 已生成并校验新机首份日常数据库备份。系统任务在 `/etc/cron.d/wuhou-production`，北京时间 03:35 备份，每五分钟更新备份状态，每十二小时检查证书续期。生产应用可以读取备份状态文件。

从运维电脑登录后使用以下命令：

```sh
ssh wuhou@8.163.112.40
sudo sh -c 'cd /srv/wuhou && docker compose ps'
sudo sh -c 'cd /srv/wuhou && docker compose logs --tail 100 app'
sudo /srv/wuhou/backup-with-status-owner.sh verify
```

在已配置午逅专用 SSH 密钥的 Mac 上，可用 `ssh wuhou-prod` 登录。密钥由本机登录钥匙串解锁。日常排查支持以下只读命令：

```sh
ssh wuhou-prod 'sudo -n /usr/local/sbin/wuhou-inspect status'
ssh wuhou-prod 'sudo -n /usr/local/sbin/wuhou-inspect app-logs'
ssh wuhou-prod 'sudo -n /usr/local/sbin/wuhou-inspect employee 2001'
```

`gateway-logs` 和 `database-logs` 分别读取网关和数据库日志。日志范围为近两小时、最多 300 行。员工查询仅返回指定工号的账号状态及近 24 小时的归档审计。发布和其他管理操作使用常规 `sudo` 验证。

## 原机材料

原机 `47.106.168.39` 作为测试机，于 2026-11-30 21:22（北京时间）停止 `wuhou-ip` 的全部五个服务。停机后该项目运行容器为零，PostgreSQL 与 Redis 正常退出（退出码 0）；应用和网关在停止期限后退出（137），两者均未触发 OOM。容器和两个数据卷 `wuhou-ip_postgres-data`、`wuhou-ip_redis-data` 均保留。部署账号 crontab 中的午逅备份、状态采集和证书续期三项已注释暂停。原任务及停机记录在测试机部署目录的 `maintenance/test-stop-20261130-ZLv0y260/`。如重新启用测试站，先检查旧 IP 的证书有效期，并按 `wuhou.cron` 核对、恢复这三项任务。

部署目录为 `/home/tago-deploy/wuhou`。本次材料位于部署账号的私有目录 `/home/tago-deploy/wuhou-migration/prepare-20261130-uD9auitj`。通过核验主机指纹的 SSH 传输到目标机的私有目录，保持目录 0700、备份文件 0600。

| 文件 | 用途 |
| --- | --- |
| `database.dump`、`postgres-globals.sql` | 清理后的全库，以及数据库角色和权限。包含员工、密码哈希、岗位、套餐、图片、填单入口、审计、序列及 Flyway 历史。 |
| `redis.rdb` | 在线 Redis 快照，保留各键原有的绝对过期时间。正式切换优先使用冻结后的完整 Redis 卷。 |
| `deployment.tar.gz`、`frontend-path.txt`、`wuhou.cron` | 正在服务的前端、Compose、真实环境配置、身份密钥、受限管理员资料、网关、证书、备份脚本和午逅定时任务。 |
| `images.tar.gz`、`images.txt` | 与原机运行版本对应的 Docker 镜像及其服务映射，另含证书工具。 |
| `history.tar` | 历史发布、运维记录、历史数据库备份和示例资料。按历史档案单独保管，其中有清理前的订单。 |
| `before-cleanup.dump` | 71 单清理前的专用恢复点。 |
| `protected.sql`、`counts.sql`、`*.sha256` | 核对员工、岗位、套餐、填单入口等关键表的内容，统计订单数据，并校验归档。 |

## 迁移操作参考

1. 核对目标机 SSH 指纹、CPU 架构、可用磁盘、Docker/Compose 版本、运行 UID/GID 和 80/443 端口。按归档、镜像展开、数据卷、备份保留量及临时空间核定容量。先传准备副本，在接收端对每份 `.sha256` 执行 `sha256sum -c`。在私有空目录展开部署文件，按原权限及数值 UID/GID 还原。历史档案放入单独目录。
2. 用 `docker load -i images.tar.gz` 装入镜像，对照 `images.txt` 核对镜像 ID。按 Compose 中使用的名称为相同 ID 补镜像标签，包括 PostgreSQL、Redis、网关和 Certbot。恢复前端到 `frontend-path.txt` 指定的位置，核对 `.env` 中的发布路径。保留身份密钥和数据库、Redis 密码，调整新公网 IP、客户填单 origin 及宿主机路径。为新 IP 或域名签发匹配的证书，检查新入口生成的客户填单链接；门店同步更新已分享的旧地址和二维码。
3. 在隔离网络中创建**新的空 PostgreSQL 17 卷**，使用原部署配置中的角色和密码初始化。本次原机业务库为 `wuhou`，业务角色为 `wuhou`，使用默认表空间。核对 `postgres-globals.sql` 中的角色属性及授权，避开重建已存在的初始化角色。将 `database.dump` 恢复到空业务库，使用 `pg_restore --exit-on-error --single-transaction`。在 `.env` 登记新卷名和新集群 `system_identifier`。核对 Flyway、账号和关键表。恢复命令见[单机单盘备份与恢复](backup-recovery.md)。
4. 约定短暂停写窗口。门店先提交各浏览器中需要保留的草稿，包含未上传的图片。浏览器本地草稿按访问地址存放，更换 IP 后新地址无法读取旧地址的草稿。暂停旧站网关、app 及其他写入方；保留旧数据库和卷。重新生成全库、数据库角色、配置及变动文件的最终副本和校验和。在冻结点执行 `protected.sql`、`counts.sql` 并记录所有业务表精确行数。停止旧 Redis 后，按实际挂载卷只读归档整个 `/data`，包含多段 AOF、manifest 和 RDB（如存在）。保持旧站停写，校验并传输最终材料。
5. 在目标机用新的空卷恢复最终数据库和完整 Redis 卷，恢复 Redis 文件属主，使用同版 Redis 和原持久化配置启动。数据库比较冻结点的全表行数、关键表内容摘要、序列和迁移版本；Redis 检查加载日志、各库键数、AOF 状态及键到期情况。仅有 RDB 的演练，可先在空目录以 `appendonly no` 加载 `dump.rdb`，再启用 AOF，等待重写成功并验证重启后数据可读。
6. 仅在目标机接入流量前执行 [IP 部署预检](ip-deployment.md)，检查 app readiness、图片服务、首页、静态资源、登录、员工岗位、套餐及图片、客户填单入口、订单和付款汇总。用原机冻结点数据核对。恢复午逅证书续期、每日备份与状态采集任务，验证新机产生的首份备份。全部通过后开放新站写入并更新门店入口。
7. 开放写入前遇到问题，可停新站后恢复旧站。新站已经接受写入时，先停双方写入、备份新库并核对新增订单和设置，再决定回切。旧机卷及恢复材料保留到迁移验收结束。
