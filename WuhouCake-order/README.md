# 订单领域

客户扫码填单、客服确认接单及来源留痕见[客户填单说明](../docs/customer-entry.md)。未确认填单独立于正式订单，不进入下述制作日历、经营统计与导出。

Order 聚合管理多个商品、客户和交付安排、整单制作、付款及历史。bootstrap 显式装配，application 管理事务；员工须完成首次改密。业务范围与缺口见[当前范围](../docs/product-scope.md)，认证契约见[账号 API](../docs/identity.md)。

## HTTP 接口

付款分页明细：`GET /api/orders/workbench/payment-orders`，参数 date、kind（RECEIPT / SHIPPING_PAID / SHIPPING_UNPAID）、page（默认 1），每页 10 条。返回 date、kind、page、total、orders；订单摘要包含 orderId、orderNo、createdAt、calendarDate、paidAt、amountCents、paymentStatus、status、currentStageCode、fulfillmentType。金额为分字符串或 null，createdAt 按业务资料权限裁剪。要求 ORDER_READ 和 ORDER_AMOUNT_READ。统计、排序与返回规则见[周历付款说明](../docs/shipping-payment-summary.md)。

JSON 使用 ApiResponse。创建订单、追加商品、备注和图片返回 201，其余成功 JSON 操作返回 200。SSE、图片二进制、XLSX/ZIP 直接返回内容；未开始输出的错误仍使用 JSON 包。

员工建单 `POST /api/orders` 要求 `X-Wuhou-Order-Submission: 3`。有效请求缺少该头或协议不匹配时返回 `503 ORDER_CREATE_CLIENT_UPDATE_REQUIRED`，不执行建单。更新客户端后用原幂等键重试。
具有订单及电话读取权限的员工手工录单时，若存在同联系电话、同北京时间取货日的正式订单（已取消和已删除除外），接口返回 `409 DUPLICATE_REVIEW_REQUIRED` 和 `data` 中的 `count`、最多三个 `orderNos`、`token`。核实为独立订单后使用原请求和幂等键，通过 `X-Wuhou-Duplicate-Check` 请求头传递该 token 后重试。

订单图片恢复通过 `GET /api/orders/{id}/image-upload-receipts?requestId=...` 核对上传结果。每批最多传入 40 个请求标识，去重后一次查询本单未移除图片的上传请求标识和商品 ID。图片列表、内容及回执各自在同一个只读事务中核对订单删除状态并读取结果。读取要求 `ORDER_READ`，已删除订单还需 `ORDER_DELETED_READ`。

正式订单按录单或确认时的商品顺序展示及导出，追加商品排在末尾，编辑和移除保留其余商品的相对顺序。V32 按既有的创建时间和商品 ID 顺序回填位置。部署 V32 时先短暂停写，完成迁移并切换应用后恢复接单。

| 方法和路径 | 用途 |
| --- | --- |
| POST /api/orders | 创建订单，返回真实 orderId/itemId |
| GET /api/orders/{id} | 详情、有效商品、各商品最近三条备注 |
| PATCH /api/orders/{id}/information | expectedVersion + changes，更正客户/交接/总额 |
| PATCH /api/orders/{id} | expectedVersion + itemId + changes，修改商品 |
| POST /api/orders/{id}/items | expectedVersion + item，追加商品。可选 Idempotency-Key UUID |
| POST /api/orders/{id}/items/{itemId}/remove | expectedVersion，软移除商品 |
| PATCH /api/orders/{id}/payment-status | expectedVersion + paymentStatus |
| POST /api/orders/{id}/production-actions | expectedVersion + action |
| PATCH /api/orders/{id}/items/{itemId}/production-status | expectedVersion + completed，所有有效商品（含主蛋糕）逐项确认 |
| POST /api/orders/{id}/fulfillment-actions | expectedVersion + action |
| POST /api/orders/{id}/cancel | expectedVersion + reason |
| POST /api/orders/{id}/restart | expectedVersion，仅已取消订单；须同时具有 ORDER_CANCEL 与 ORDER_PRODUCTION_UPDATE |
| GET /api/orders/{id}/notes/{noteId} | 按订单 ID 和备注 ID 读取一条 NOTE 原文，沿用订单与已删除读取权限 |
| POST /api/orders/{id}/notes | content、可选 itemId，空 itemId 为整单备注 |
| GET /api/orders/{id}/activities | 可选 itemId/type，page 从 1 起、size 默认 20/最大 100 |
| GET /api/orders/calendar/days | from/to，按取货日汇总 [from,to)，最多 42 天；每日返回总单数、未完成数、首单 ID、首件商品名及按权限显示的手机号后四位 |
| GET /api/orders/workbench | date，指定门店日期的统计与未完成/未取消待办 |
| GET /api/orders/workbench/receipt-summary | date，按北京时间付款日汇总订单数和金额 |
| GET /api/orders/workbench/cake-bases | date，按取货日期汇总蛋糕尺寸、胚口味及数量 |
| GET /api/order-packages | keyword 名称子串搜索、page 默认 1、size 默认 20/最大 50，返回 Page |
| GET /api/order-packages/{id} | 有效套餐详情，包含 version 和 updatedAt |
| POST /api/order-packages | name + items + originalAmountCents + 可选 memberAmountCents；带 UUID Idempotency-Key，返回 201 |
| PUT /api/order-packages/{id} | 同新建字段，另含 expectedVersion，返回 200 |
| GET /api/order-packages/{id}/items/{itemId}/images/{imageId} | 经授权读取当前条目的图片 |
| DELETE /api/order-packages/{id}?expectedVersion=版本号 | 软删除套餐，返回 200 JSON；不影响已带入订单的商品 |
| GET /api/orders/stream | Bearer + Fetch SSE |
| GET /api/order-updates | 当前账号两类未读总数、快照和指定分类的分页列表。category 为 CREATED 或 STATUS，page 从 1 开始，每页 20 条 |
| POST /api/order-updates/read | 提交 category、orderId 和所见 version，只标记匹配版本已读 |
| POST /api/order-updates/read-category | 提交 category 和列表返回的 snapshot，标记该快照内的本类提醒已读 |
| POST /api/orders/{id}/images | multipart file、必填有效 itemId，可选 UUID Idempotency-Key |
| GET /api/orders/{id}/images | 图片元数据，不读取二进制 |
| GET /api/orders/{id}/images/{imageId} | 认证图片内容 |
| DELETE /api/orders/{id}/images/{imageId} | 软移除图片 |
| POST /api/orders/{id}/exports/xlsx | 导出已保存的单笔订单，无请求体，需店长岗位及订单导出和相关资料读取权限 |
| POST /api/orders/exports/zip | from/to、可选 status/fulfillmentType/paymentStatus |
| POST /api/orders/recognition/parse | text，规则识别，不调用模型 |
| POST /api/orders/recognition/assist | text、allowExternalProcessing，可选语义补充 |

订单接口由业务能力授权，登录和首次改密是前置条件；财务查询、付款汇总和导出还要求相关数据读取权限，见[权限契约](../docs/authorization.md)。

## 录单、修改与一致性

### 套餐填写模板

首页“套餐管理”与“订单查询与统计”同级，仅店长 `STORE_MANAGER`（含迁移前的 `MANAGER`）可维护；套餐列表和详情还允许具有 ORDER_CREATE 权限的员工读取，写接口与应用服务均校验店长岗位。

套餐名称去掉首尾空白后为 1–80 个字符，有效套餐名称区分大小写且唯一，已删除套餐的名称可重新使用。套餐总数不设上限，列表按 updatedAt 降序和 ID 稳定分页，同一响应的套餐和总数来自同一数据库快照；keyword 按普通文本子串匹配，不把 `%`、`_` 当通配符。

每个套餐至少一项商品。条目使用稳定 UUID `itemId`、`name`、固定类型 `OTHER`、正整数 `quantity`、可选多行备注 `attributes.specification`、可选报价 `unitPriceCents`／`memberPriceCents` 及可空 `imageId`。套餐原价与会员价以保存请求提交的金额为准，均可留空，单位为整数分。商品报价单独保存，会员单价未填时参考合计使用原单价。

无新图片时可提交 JSON。带新图片的 POST/PUT 使用 multipart：`package` 部件为相同契约的 application/json，文件部件名为该行的新 `imageId`。每行最多一张，图片限 JPEG/PNG、单张 5 MiB、整次请求 64 MiB。保留原图时使用同一条目和图片 ID，无需再次上传。保存、替换、清理图片与套餐写入在同一事务；已删除或替换的图片退出当前模板。可下单的员工仍可读取模板与图片；只有店长或具备金额查看权限的员工可读取套餐价格。

带入时仅合并类型、名称、规格和报价均一致的其他商品，保留已有图、缺图才补。无图片上传权限的录单员工仍可导入商品及报价，页面提示本次未带入的参考图。空白草稿采用套餐售价，有内容或金额的草稿先确认合并结果和整单金额。员工确认带入时，前端向 `POST /api/order-packages/{id}/imports` 提交 `draftId`、所见的 `version` 和本次操作的 `Idempotency-Key`。数据库在同一条语句中固定该版本的商品、报价、图片及员工的导入记录。同版由不同员工或不同草稿导入时共用一份快照。跨版本图片按实际存储字节的 SHA-256 共用快照图片内容，各版本保留自己的文件名、商品关联和报价。改名、改备注、调价以及重新选择同内容文件只增加版本引用。相同账号和操作键重试可取回原版本。主动再加一份使用新键。导入完成后可以在订单上调整数量、金额和商品。

草稿携带每次导入的标识。预览图片使用原图片路径加 `?importId=…`，按账号读取快照。建单请求的 `packageImportIds` 记录本单采用的导入操作，`packageImages` 以目标订单商品 UUID 为键，值含 `packageId`、`itemId`、`imageId`、`packageVersion` 和 `importId`。提交协议后缀为 `+package-imports`。建单事务一次性写入订单、所选快照图片及活动记录，成功重试返回原订单。模板调价、撤图或删除均不影响已确认的导入。原有本机相册图继续走上传队列。

单实例升级时，在网关暂停店长创建、编辑（含换图）、删除套餐以及录单页导入，排空旧后端在途写请求。V45 回填图片宽高并将两列设为必填，V46 建立导入快照，V47 归并历史快照图片。迁移完成并确认新版后端就绪后接入流量，再发布前端并解除停写。故障恢复时，按数据库已完成的迁移选择兼容镜像：V45 生效后写入套餐新图必须提供宽高，V47 生效后写快照必须使用共享图片内容表。[单机停写、排空与解除命令](../docs/dev-ops/ip-deployment.md#套餐快照迁移停写)

旧草稿中没有导入标识的图片沿用 `+package-images` 提交协议及有效来源核对。旧图已经撤下时，返回 `409 PACKAGE_IMAGE_CHANGED` 和目标商品 ID，员工可以恢复草稿核对。

PUT 与 DELETE 以 expectedVersion 条件更新，旧版本返回 409 CONCURRENT_MODIFICATION；已删除套餐详情返回 404 PACKAGE_NOT_FOUND。有效套餐同名写入由数据库唯一索引保证，返回 409 PACKAGE_NAME_CONFLICT。发生版本冲突后，店长可读取最新版本，按商品标识合并独立的图片、价格和备注修改。双方修改同一字段或发生删除与编辑冲突时，先选择保留的内容，再保存合并结果。

创建请求携带 UUID Idempotency-Key，相同标识和相同内容返回原套餐，不增加套餐及审计记录；同标识并发请求在现有事务内串行核实，避免误报名称冲突。原套餐已被修改或删除时分别返回 409 PACKAGE_CREATION_CONFLICT 或 404 PACKAGE_NOT_FOUND。前端在结果未确认时锁住输入，按原标识确认创建；修改、删除先读取详情核实，必要时按原版本重试。新建、修改、删除与 order.package_created / order.package_updated / order.package_deleted 审计同事务提交。完整 before/after 保存在 cake_order_package_change，审计 details.changeId 关联快照，并含名称、版本和商品项数摘要，避免通用审计单字段长度限制影响套餐保存。

套餐创建、修改和删除成功提交后，通过现有 `/api/orders/stream` 连接发送 `package.changed`，仅携带 packageId、version、deleted，不包含套餐名称或商品内容。前端取消旧的列表读取和目标套餐在途带入读取，再重新查询所有活动套餐列表；ready、网络恢复和页面回到前台时补读，进入新建订单时也重新核对。已删除或移出当前筛选的选项清空，当前分页失效时回到有效页。已导入套餐的草稿通过 `GET /api/order-packages/imports/{draftId}/changes` 补读本账号的最新变更，按导入版本轻提示修改人和时间，包括删除。录单页在实时连接不可用且已有导入时每分钟补查，恢复草稿和返回前台也会核对。在途带入取消后提示核对，迟到响应不追加旧商品。回滚、内容未变的保存、旧版本冲突、幂等创建重试及重复删除不发送变更通知。通知沿用现有单实例 SSE 会话与权限边界，复用订单实时连接。

V18 为 V17 的增量迁移，保留既有商品和创建时间并初始化版本、修改时间。启用唯一索引前检查去空格后重名，发现重名即停止，不自动改名或删除；应由店长确认名称调整后重试迁移。可在升级前只读检查：`SELECT btrim(name), count(*) FROM cake_order_package GROUP BY btrim(name) HAVING count(*) > 1;`。

~~~json
{
  "customer": {"customerName":"合成客户","phone":"13800000000","memberPhone":null,"buyerName":null},
  "fulfillment": {
    "type":"DELIVERY","address":"合成市示例路1号",
    "requestedReceiveDate":"2026-11-01",
    "requestedReceiveAt":"2026-11-01T19:00:00+08:00",
    "plannedHandoffAt":"2026-11-01T18:00:00+08:00"
  },
  "items":[
    {"name":"生日蛋糕","productType":"CAKE","quantity":1,"unitPriceCents":19929,
     "attributes":{"size":"8","flavor":"动物奶油","base":"原味","filling":"芒果"}},
    {"name":"杯子蛋糕","productType":"CUPCAKE","quantity":6,"attributes":{}}
  ],
  "totalAmountCents":32050
}
~~~

- phone、requestedReceiveDate 和至少一件有名称/数量的商品必填；DELIVERY 必须有非空地址，PICKUP 可空。客户姓名、会员电话、客户侧下单人、交接时间 plannedHandoffAt、计划出品时间、报价和总额可选。只填日期且无具体时刻时，取货时间保存为 null，之后可补填或清空。正式 API 的 phone 是最长 32 字符的非空文本，不提供电话真实性验证。
- 数量为 1–2147483647 的整数；订单与套餐金额为 0–9007199254740991 的整数分，超限、小数或负数返回 400 VALIDATION_FAILED。空值与 0 不同；汇总金额以精确整数分字符串返回。
- 商品类别为 `CAKE`（蛋糕）和 `OTHER`（其他）。V27 统一旧非蛋糕类别，将其业务属性整理进多行规格；所有历史套餐行转为其他。活动日志不重写。
- 新建订单可选传 `referenceUnitPriceCents` 与 `referenceMemberPriceCents` 保存参考报价，要求金额读取权限。`pricingMode` 缺省或为 `MANUAL` 时整单原价和会员价独立填写。兼容旧 `ITEM_SUM` 创建请求，创建时计算一次并将结果保存为手填金额。旧创建请求的幂等指纹保持兼容。V28 将旧草稿恢复生成的固定格式报价从备注迁入商品报价列。详情与导出仅向有金额权限的员工显示报价。
- productType 省略时默认 CAKE，去空格并转为大写。attributes 保留未知规格；CAKE 的 base/filling/flavor 缺失、null、空字符串或纯空白时，写入和读取均使用原味/芒果/原味奶油；明确填写的值保留。历史读取不写库，以后保存时写入默认值；客户填单及核对复用相同默认值。新建、追加及明确修改的蛋糕 `size` 使用自由文本，仅移除首尾空白。统计和筛选按文本精确匹配，例如 `8`、`8.00` 和 `8寸` 分别统计。旧规格可继续读取。
- 商品分类统一为 CAKE、TEA_BREAK、COOKIE、SNACK、DRINK、READY_BAKERY。V22 归并订单商品、套餐、待确认核对数据中的旧分类，保留 attributes、原始填单和历史快照。写入时归一化 DONUT/CUPCAKE/OTHER→TEA_BREAK、BREAD→READY_BAKERY；未知历史类型保留读取。蛋糕统计仍只统计 CAKE。
- 时间以 ISO 8601 带偏移输入、UTC 输出，界面统一为取货与出品。取货为客户或配送员从门店取走商品的时间。前端出品默认取货前一小时，手动值保持并可恢复自动；接口的 plannedFinishAt 接收最终安排，允许空值。
- 公开字段名不变。新建以 plannedHandoffAt 优先，缺失回退 requestedReceiveAt，写入时同步两者和北京时间 requestedReceiveDate。PATCH 明确修改取货时间时同步旧收货字段；传 null 可清除时刻，日期仍必填。历史订单查询优先 plannedHandoffAt，再回退 requestedReceiveAt 和 requestedReceiveDate；日历、工作台、经营查询 RECEIVE、出货汇总和日期导出使用同一有效取货日期。无关编辑不回填，来源记录及审计保留原值。客户填单 Review 的 plannedFinishAt 为可空出品时间。
- 员工手工创建订单固定归属当前认证员工；请求中的 creditedEmployeeId 保留兼容接收，但不用于选择手工订单归属。客户扫码填单确认仍使用核对时显式选择的在职员工。旧单不推定归属。详情 creditedEmployee 含 ID、工号和姓名快照；createdBy 始终是实际创建人。资料 changes 还接受 creditedEmployeeId，改变归属同事务记录前后值和实际操作者。
- 资料 changes 接受 customerName、phone、memberPhone、buyerName、fulfillmentType、address、requestedReceiveDate、requestedReceiveAt、plannedHandoffAt、plannedFinishAt、totalAmountCents、creditedEmployeeId。商品 changes 接受 name、productType、quantity、unitPriceCents、memberPriceCents、attributes。未提交字段保持，允许清空的字段为 null；attributes 顶层合并、null 删除（蛋糕 base/filling/flavor 回落默认），结构值整体替换。
- 所有状态都能更正资料和约定金额；商品仅在出胚、夹层、抹面、装饰可增删改，待配送须先退回装饰。至少一件有效商品；软移除保留历史，不能再编辑该商品或为其添加备注。
- 手工追加支持可选 UUID `Idempotency-Key`，按订单和操作者隔离。首次使用 `expectedVersion`。同键同商品内容重放返回当前可见订单且不再写入，同键异内容返回 `409 IDEMPOTENCY_KEY_CONFLICT`。工作台自动通过 `GET /api/orders/{id}/item-addition-receipts/{requestId}` 查询当前操作者的提交结果，需 `ORDER_READ` 及该订单读取权限。查询参数 `productType` 和 `priced`（默认 false）用于判断重新添加资格，返回 `added`、`canRetry`、订单号 `orderNo` 和订单 `version`。查询与追加按同一订单锁排序，查询不会修改订单、记录活动或执行追加。新追加按订单当前有效商品和岗位写权限校验。
- 追加商品时回到出胚。若此前已进入下一工序，则重置有效商品的备齐勾选。商品名称、类型、数量或规格变更会清除该项备齐勾选。价格修改和移除保留节点。商品变化保留整单原价、会员价和成交金额。已付款订单的成交金额受锁定。显式登记支付方式需要已填写成交金额。更正交接方式时，整单状态保持当前节点。

写请求带当前 expectedVersion。有效资料、商品、付款和状态变化同事务推进一次版本并记录活动；无实际变化仍校验版本，但不写版本/时间/活动。409 CONCURRENT_MODIFICATION 后须读取最新状态人工复核，不自动重试。备注、图片不增加订单版本，仍会发 SSE；导出不记新活动、不发 SSE。

创建接口可带 UUID 格式的 `Idempotency-Key` 请求头。标识按实际创建员工隔离；同标识及相同内容的并发或后续重试仅创建一单、一组商品及一条创建活动，后续请求返回原订单的最新详情，不再推送创建事件。相同标识改用不同内容返回 409 IDEMPOTENCY_KEY_CONFLICT。预约标识、订单和创建活动同事务提交，失败全部回滚；仅保存请求内容指纹及订单引用，不复制客户资料。已成功的提交即使归属员工随后归档，仍可重试读取原单。未带此请求头的调用每次创建新单；网页在当前草稿生命周期内始终携带标识。

## 整单状态

新订单为 `CAKE_BASE`、`UNPAID`、version 0。整单 `status` 表示当前节点，整单 `currentStageCode` 保留在 API 响应中，值为 `null`。付款可独立更正。UNPAID→PAID 记录 paidAt，重复确认保留原时间，改回 UNPAID 清空时间。历史已付款且无日期的订单仍显示时间未记录。

| 动作 | 当前节点 | 结果 |
| --- | --- | --- |
| `COMPLETE_BASE` | 出胚 `CAKE_BASE` | 夹层 `LAYER` |
| `COMPLETE_LAYER` | 夹层 `LAYER` | 抹面 `FROSTING` |
| `COMPLETE_FROSTING` | 抹面 `FROSTING` | 装饰 `DECORATING` |
| `COMPLETE_DECORATION` | 装饰，全部有效商品已勾选备齐 | 待配送 `WAITING_DELIVERY` |
| `COMPLETE_DELIVERY` | 待配送，方式为配送 | 已配送 `COMPLETED` |
| `CONFIRM_PICKUP` | 待配送，方式为自提 | 已配送 `COMPLETED` |
| `ROLLBACK_PRODUCTION` | 夹层、抹面或装饰 | 退回上一道工序 |
| `REOPEN_PRODUCTION` | 待配送 | 退回装饰 |
| `ROLLBACK_FULFILLMENT` | 已配送 | 退回待配送 |

普通回退保留商品备齐勾选。退回出胚或通过 `POST /api/orders/{id}/restart` 恢复已取消订单时，将所有有效商品重置为 `NOT_STARTED`。恢复要求 `ORDER_CANCEL` 和 `ORDER_PRODUCTION_UPDATE`，通过独立接口记录 `RESTART_CANCELLED` 活动。每次移动推进一次版本，事务内记录前后状态，提交后推送 SSE。取消需提供原因，适用于出胚到待配送的订单。

升级由 Flyway V25 执行。旧待制作和未确认夹层的制作中单转为出胚，旧已夹层转为抹面，旧已抹面和其他已确认转为装饰。旧待自提及配送中转为待配送。保留交接方式、原有勾选、付款、版本及审计记录。部署时暂停写入并备份数据库，迁移前后按状态核对数量，前后端同批切换并刷新已打开页面，再恢复写入。

活动包含服务端操作者和昵称快照、时间、动作及适用的 before/after；按 createdAt/id 倒序分页。各商品最近三条 NOTE 只属于该商品，整单备注不混入。详情及写响应中的商品备注超过 1024 字符时只返回前 1024 字符与省略号，`details.contentTruncated=true`。备注接口和导出仍保留全文。历史导出活动继续可读，不再新增。

## 查询与 SSE

日历使用 [from,to)；工作台 date 按 Asia/Shanghai。非法、反向、空或超过 42 天的日历范围返回 400。统计字段：totalOrders 是全部订单数，createdOnDate 是门店当天创建数，deliveryDueOnDate 是该取货日尚未完成/取消的配送订单数，均不是商品数量统计。

`GET /api/orders/workbench` 的 `includeMetrics` 默认 `true`，继续返回上述统计；显式传 `false` 时 `metrics` 为 `null`，只读取当天订单、商品及备注，不计算全局统计。页面统计使用当天全部有效订单。

工作台使用 `GET /api/orders/workbench/cards`，必填 `date`，可提供 `status`、`fulfillmentType`（`DELIVERY` 或 `PICKUP`）、`paymentStatus`、`view`、`cursor`、`focusOrderId`。省略 `view` 时依次按待处理、已交接、未知状态和已取消分组，组内按取货时间、订单号、ID 分页，时刻待定排在组末。游标包含状态分组，更新前已打开的页面如翻页失败请刷新。`view=production` 按取货日选单，先列待处理订单，再列已交接、未知状态和已取消订单。各组按出品时间、订单号、ID 分页，出品待定排在组末。`view=delivery` 按配送时间分页，已送达排在最后。付款筛选需要金额权限。返回最多 50 张卡片、`nextCursor`、筛选后的总数和分组计数、当日运营统计及符合筛选的可选定位卡片。游标仅用于相同日期、视图和筛选。卡片中的超长规格和备注提示查看订单详情。原完整接口单日超过 100 单或约 4 MiB 的读取预算时返回 `413 WORKBENCH_RESULT_TOO_LARGE`。

正式订单新增和修改的地址限制为 2,000 个字符，规范化商品规格最多每件 128 KiB、有效商品合计 1 MiB。历史超限记录可读取、修改其他字段或缩短已有超限字段。

每张工作台订单的 `latestNote` 返回整单及有效商品中最新的一条 NOTE，按 createdAt/id 倒序确定；没有备注时为 null。已移除商品的备注不参与卡片摘要，各商品的 recentNotes 仍只包含该商品最近三条备注。

日历响应增加只读 `customerPhoneLast4` 字符串，保留客户手机号末四位及前导零，仅用于日期概览；工作台响应不增加此字段，继续返回 `customer.phone`。日历和工作台均包含该取货日全部状态（含完成、取消）的订单；前端日期概览显示全部订单，筛选仅作用于当天时间轴列表。经营查询 `GET /api/admin/orders` 按订单查询及客户、金额、业务资料读取能力授权，参数 from/to（右开区间，最多 366 天）、dateBasis（RECEIVE 默认按取货日期，CREATED 按北京时间录单日期）、status/paymentStatus/fulfillmentType、sizeInches、creditedEmployeeId、unassigned、includeCancelled、keyword、page/size（1 起、最大 100）。未知枚举、非法日期/UUID/分页返回 400；空结果正常返回空列表及零统计。sizeInches 接受尺寸文本，只匹配有效 CAKE 商品。尺寸分组和筛选仅去掉首尾空白，按文本精确匹配并累加 quantity，缺失或空白尺寸归为“尺寸未填写”。

`allUnpaid=true` 查询全部历史未付款订单，不限日期，忽略其他筛选，包含已取消单，按 created_at、order_no、id 升序；支持分页与同口径导出。

查询返回整段范围的 totals、sizes、employees，分页仅影响 items。尺寸按相同文本分组，各组订单数分别去重，混合尺寸订单会进入多组，不可相加；员工按稳定账号分组，显示最近录单的归属快照，历史未归属独立成组。金额仅求已填写约定金额，按手动付款标记分列，并单列未填金额订单数；不按尺寸分摊整单金额，本阶段提供员工业绩汇总，不计算提成。

`GET /api/admin/orders/export` 使用相同业务条件及可重复读快照，返回“统计”“尺寸统计”“员工业绩”“订单明细”“商品明细”五张 XLSX 表。最多 10,000 单、50,000 项商品。订单商品描述和商品明细各限 8 MiB，商品规格与历史价格说明计入商品明细限额。长规格继续分段写入商品续行，数量仅在首行填写。超长尺寸和订单商品描述的续段写在同一行右侧带段号的列，排序和筛选时随业务行移动。超限返回 REPORT_LIMIT_EXCEEDED。默认排除取消单；includeCancelled=true 包含，status=CANCELLED 明确只看取消。约定总额不是实收或提成；JSON 金额汇总/明细用整数分字符串保留精度。导出数量为可计算的数值单元格，工号/订单号等为文本，不执行输入公式；表头冻结并支持筛选。

SSE 使用带 Bearer 的 Fetch，先发送 ready/data={}，提交成功后发送 order.changed，载荷为 orderId、itemId、changeType、version、orderNo，不携带客户联系方式。资料迁日、备注和图片同版本通知都触发 REST 重取；不能用版本相同丢弃通知。读取和导出不推送。订单与接收人的未读提醒在同一事务写入，按账号、分类和订单合并。本人操作不计入未读。提醒显示订单名称及对应商品的尺寸，优先选取第一件有效蛋糕商品，无尺寸时仅显示名称；状态修改另附变更类型。前端在收到订单变更、连接就绪时重新查询未读；标记已读提交后，服务端向该账号的在线连接发送 inbox.changed，以同步其他设备。完整操作可查订单日志。

连接绑定账号、会话和凭证版本，注册及每个 ready/事件/心跳发送前复验身份。同进程凭证撤销成功提交后清空旧流队列并关闭，回滚不误断；新版本和其他员工保持。单实例、15 秒心跳、最长 5 分钟，不持久化、不重放、不支持 Last-Event-ID。跨进程账号变更由后续复验兜底，空闲连接最迟下一次心跳关闭。

断开后的 I/O 生命周期交由 Servlet 完成，已识别的断连仅记 DEBUG，不再输出 JSON；真正未知服务端故障仍诊断。已输出的字节不能撤回。源码与实际回归见[会话撤销](../docs/verification/2026-10-16-sse-revocation.md)、[正常断开](../docs/verification/2026-10-16-sse-disconnect.md)。

## 图片与导出

创建商品项接受可选 UUID `itemId`，提供时作为新商品的稳定标识，重复标识返回 400，与已有商品冲突返回 409；省略时由服务端生成，旧请求的创建幂等指纹保持。

员工新建订单时可逐商品选图并随本机草稿恢复；订单创建后按商品 ID 上传 JPEG/PNG。上传必须指定有效商品，检测真实内容并解码，不能仅凭扩展名/MIME 放行。元数据与 BYTEA 内容同事务写入，图片及活动失败一并回滚。上传可带 UUID Idempotency-Key，订单内唯一；相同键及相同商品、规范化文件名和原始内容返回原图，不重复写图、活动或通知；同键不同请求返回 409，原图已移除时也返回 409。每商品计数与幂等检查在订单行锁内执行。移除释放额度并保留历史；商品移除后图片可查阅，但后续导出不包含该商品的图片。内容请求认证、no-store、nosniff；不支持 HEIC 或 OCR。

| 资源 | 上限 |
| --- | --- |
| 单图 | 5 MiB；宽高各不超过 8192，总像素不超过 2400 万 |
| 每商品图片 | 5 张未移除图片，每单最多 40 张有效图片，图片内容累计最多 32 MiB（含已移除但仍保留的图片）；历史超额及未关联图片继续读取 |
| multipart | 单文件 5 MiB、单请求 6 MiB |
| 批量导出 | 42 天、100 单、最多 800 张图片；超量报错，不截断前 100 单 |
| 输出文件 | 每份 XLSX 64 MiB，ZIP 256 MiB |
| 正文预检 | 8 MiB，商品与所读取备注合计最多 10000 条；包含内部读取的历史商品/最近备注 |

ZIP 筛选 from/to 是取货日期右开区间，界面结束当天须先加一天；未筛选状态时包含完成和取消。空结果、非法筛选、超范围/数量/内容均返回可理解错误。

XLSX 含“订单信息、商品明细、工作备注、参考图片”四张表。有效商品规格转换为可读字段，状态和类型使用中文；备注及图片通过商品序号、名称关联，不展示内部 UUID、版本、原始 JSON。包含全部整单备注、各有效商品最近三条备注和有效图片，图片实际嵌入。金额精确转为元文本，未填金额显示“未填写”，零元显示 0.00；时间按北京时间，长文本拆连续行，文本不作为公式执行。ZIP 根目录每单一个安全订单号文件名，使用 UTF-8 和普通 Deflate；每单模板与单独导出一致。单单与经营导出的订单状态按自提或配送显示，未限定交接方式的经营筛选显示“待交接／已交接”，商品制作完成显示“已完成”。

`POST /api/admin/orders/exports/zip` 接收管理查询 JSON 条件，按全部匹配订单生成逐单 ZIP，最多 100 单、256 MiB。管理查询及该导出接受 `deleted=true`：按删除日期筛选已删除订单，包含原已取消订单。已删除查询的 totals 仅 orderCount 有意义，其余统计字段为零，sizes/employees 为空；汇总表导出拒绝该模式。单单 Excel 和 ZIP 显示删除员工、原因和时间。删除、恢复及图片维护命令见[维护说明](../docs/order-maintenance.md)。

短 REPEATABLE_READ 事务固定订单、备注和有效图片 ID，事务外逐单生成文件；后续移除不破坏正在生成的既有快照，后续上传不混入。导出不新增活动、不改变版本/状态/付款，临时文件在正常结束、异常和复制中断时清理。文件名分别为订单-{orderNo}.xlsx、orders-{from:yyyyMMdd}-{to前一天:yyyyMMdd}.zip。

常见错误：400 VALIDATION_FAILED/INVALID_IMAGE/IMAGE_DIMENSIONS_EXCEEDED/EXPORT_LIMIT_EXCEEDED/EXPORT_EMPTY；404 ORDER_NOT_FOUND/IMAGE_NOT_FOUND；409 CONCURRENT_MODIFICATION/ORDER_NOT_EDITABLE/ORDER_IMAGE_LIMIT_EXCEEDED 或非法状态转换；413 IMAGE_TOO_LARGE/EXPORT_FILE_TOO_LARGE/EXPORT_CONTENT_TOO_LARGE；415 UNSUPPORTED_IMAGE_FORMAT。固定限制以 [OrderFileLimits](src/main/java/org/xaspire/WuhouCake/order/domain/model/valobj/OrderFileLimits.java) 和 bootstrap multipart 配置为准。

## 可选文本识别

RecognitionDraft 非持久化，fields 映射客户/交付/总额，items 为各商品候选。每个字段独立包含 value、source（RULE/MODEL/DEFAULT，缺失为 null）、evidence、needsReview、issues；整数分候选用十进制文本，正式订单仍提交整数。部分字段失败不丢弃其他有效候选。

规则支持明确年份日期、中文月日、今天/明天/后天和常见中文时刻，也支持电话、标签、编号商品、数量和金额规范化以及正文和须知分段。只提取明确标注的尺寸，并保留尺寸文本。缺年份取北京时间不早于当天的最近合法日期，补入的年份随字段 issues 返回。日期和时刻分行时先收集再校验，冲突返回字段原因。预定单的收货日期归旧收货信息，取货日期归取货信息。新建页优先带入明确的取货候选。仅给出取货日期时，识别结果的 plannedHandoffAt 保留 RULE 来源和空值，取货日期由 requestedReceiveDate 返回。连贴多张带标题的预定单时只解析第一张，单行拼接也可在带字段的第二个标题处截断。原文最多 12000 字符、最多 20 个商品块，超限告知且不串入最后一项。须知中的配送门槛、餐具尺寸、可选夹馅不作为本单事实；只有日期不补时刻，不猜名称/数量，不推断会员、付款或交接方式。不能确定的内容待人工。

前后端共用 [cake-defaults.json](src/main/resources/order/cake-defaults.json)：CAKE 默认原味内胚/芒果夹馅，DEFAULT 与原文明示分开，显式夹馅优先；非蛋糕不套用默认。旧口味模板的芒果等选项是夹馅，不是奶油。修改默认资源需重建前后端。

录单页只调用 parse 规则识别。保留的 assist 接口在服务端重新解析，仅在 allowExternalProcessing=true 且有合适商品语义片段时调用百炼。只补充已定位商品的名称、奶油、内胚、夹馅、祝福语和要求；不补客户/日期/数量/金额，不新增商品。模型值须通过固定本地 Schema 子集、类型、归属和连续原文证据校验；类名/未知占位、矛盾建议或规则冲突拒绝。MODEL 始终待确认，不能自动保存。

两接口认证、no-store，不创建订单、不记活动、不改版本或持久化原文；模型失败保留规则和手工录单，不重试整个过程。正式创建仍由原订单接口完整验证。

### 百炼配置

~~~dotenv
RECOGNITION_ASSIST_ENABLED=false
RECOGNITION_ASSIST_BASE_URL=https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
RECOGNITION_ASSIST_MODEL=qwen3.7-flash
RECOGNITION_ASSIST_TIMEOUT_MILLIS=8000
RECOGNITION_ASSIST_MAX_CONCURRENT=2
~~~

DASHSCOPE_API_KEY 仅通过服务端受限配置注入；普通 .env 文件不会由 Spring 自动加载。缺配置时禁用补充，保留规则/手工功能。Compose 当前没有透传这些识别变量，启用时需调整服务器环境映射。仅发送待理解的商品片段及归属，不重复发送已解析姓名/电话/地址；片段仍须人工检查个人信息。真实客户外发须另获明确授权，前端逐次展示片段并征得同意。不得输出密钥、原文或模型正文到业务数据库/生产调试日志。

使用现有 RestClient/JDK HTTP/Jackson，无 AI SDK 或新依赖。HTTPS 入口（HTTP 仅本机测试）、连接最长 2 秒、请求默认 8 秒（1–60000 ms）、并发默认 2（1–8）；满额立即降级，不排队、不自动重试、不重定向。每片段最多 2000 字符、合计 4000，响应 64 KiB、输出 2048 token。固定 [Schema](src/main/resources/order/recognition-assist-schema.json) 仅使用已实现的 object/array/string、required、additionalProperties、enum、长度/数量子集，禁止远程引用；新增关键字需补实现和测试。

调用按供应商 token 计费，费用和数据保留以[百炼价格](https://help.aliyun.com/zh/model-studio/model-pricing)、[服务说明](https://help.aliyun.com/zh/model-studio/faq-about-alibaba-cloud-model-studio)为准，不承诺零保留。只完成过 5 次合成真实调用，未核查账单或验证真实客户语料；初次语义问题及有限复测见[百炼报告](../docs/verification/2026-10-16-bailian-live.md)。生产默认关闭。

## 验证

常规单元、ArchUnit、真实 HTTP/数据库、文件及故障回归命令统一维护在[验证摘要](../frontend/verification.md#验证入口)。原阶段测试数量、分支操作过程和 Slice 计划不再作为当前契约；独立验收报告保留其执行基线与未验证边界。

文字识别支持“规格（寸）”“规格(寸)”作为 size 标签，原“尺寸／蛋糕尺寸”继续可用；普通“规格”仍映射 specification，不根据寸数猜测商品分类。表单中的“蛋糕胚”仍对应 base，接口字段和历史数据格式保持。

### 下单方式

员工创建订单可选填顶层 `orderingMethod` 文本；资料修改使用 `changes.orderingMethod`。
该字段独立于支付方式、配送／自提和填单来源，去除首尾空白后最多 80 字符，空内容保存为 `null`。
详情在具有 `ORDER_BUSINESS_DETAILS_READ` 或 `ORDER_ORDERING_DETAILS_READ` 权限时返回实际值；修改沿用 `expectedVersion` 和资料修改审计。
旧请求可省略。扫码填单不会自动写入“小程序”。逐单 Excel 的“订单信息”工作表分别列出下单方式、付款状态和支付方式，经营查询及导出可组合筛选这三项。统计汇总 Excel 的“订单明细”在“支付方式”右侧逐单列出“下单方式”，未填写时留空。

### 整单双报价与支付登记

`POST /api/orders` 新增可选 `originalAmountCents`、`memberAmountCents`、`paymentMethod`。金额为整数分，会员价非 null 时优先（包括 0），否则采用原价，成交金额继续通过 `totalAmountCents` 返回并用于汇总；同时传入不一致的成交金额会被拒绝。带有效建单协议头的请求可继续只传旧金额字段 `totalAmountCents`。

方式为 `UNIONPAY`、`MEMBER_CARD`、`BANK_TRANSFER`、`SERVICE_WECHAT`（客服微信）、`WECHAT_PAY`（微信小程序）、`CASH`、`DOUYIN_GROUP_BUY`（抖音团购）、`MEITUAN_GROUP_BUY`（美团团购）、`YINBAO_PAY`（银豹付）、`UNPAID`。省略时沿用未付默认值，指定非未付方式需付款操作权限，创建事务内同时保存已付款和服务器时间。各方式用于人工登记付款。

`PATCH /api/orders/{id}/information` 可更正双报价，服务端重新计算成交金额；修改金额不改付款状态或付款时间。`PATCH /api/orders/{id}/payment-status` 支持同时传 `paymentMethod`，状态与方式必须一致。登记为已付款需要成交金额，零元是有效金额。已付款时只改方式保留原付款时间。两类写入沿用 `expectedVersion` 与审计，创建沿用幂等标识。V26 新增可空列，不回填历史订单渠道或报价。


### 商品修改与备注重试

订单编辑权限允许在待交接状态修改、追加或移除商品。涉及制作内容的修改和商品增删会原子退回装饰并记录状态变更。修改后的商品需要重新备齐，新增商品为未备齐，其他商品保留完成状态。相同值和仅提交商品参考报价字段（`referenceUnitPriceCents`、`referenceMemberPriceCents`）的修改不退回。参考报价字段要求金额权限，`null` 清除对应报价。商品编辑保留整单原价、会员价和成交额。已交付和已取消订单禁止修改商品。

`POST /api/orders/{id}/notes` 接受可选 UUID 请求头 `Idempotency-Key`。同员工、订单和标识使用相同备注对象及正文重试时返回原备注，变更对象或正文返回 `409 IDEMPOTENCY_KEY_CONFLICT`。标识随备注保存，重复请求不发布更新通知。订单被删除期间拒绝写入，已发布的备注和标识继续保留。旧客户端省略该请求头时沿用原发布行为。

## 历史商品汇总计价兼容

V31 为已有订单设置 `MANUAL`，不推算或分摊历史报价。V34 将自动合计订单切换为手填金额模式，保留原价、会员价和成交金额。新订单通过 `referenceUnitPriceCents`／`referenceMemberPriceCents` 保存可选的整数分单价。金额上限为 9007199254740991 分，数量为正 32 位整数，乘法与加法均检查溢出。

旧客户端传 `ITEM_SUM` 新建订单时，服务端按商品计算一次报价，保存为 `MANUAL`。只有会员单价的商品可参与成交额合计，原价合计为空。后续通过资料接口修改整单报价，已付款订单须先撤销付款登记。登记付款时缺少成交额返回 `409 ORDER_QUOTE_INCOMPLETE`。配送与收款报表读取持久化的 `totalAmountCents`。

整单付清后，建单和付款更新接口可传 `paymentMethods` 渠道数组；空数组表示未付，数组只含实际渠道。`paymentMethod` 兼容旧客户端的单渠道登记。更正多渠道订单须使用新接口字段；撤销整单登记同时清空方式和付款时间。V44 将历史渠道迁移至订单主表的 `payment_methods` 数组。逐单 Excel 在同一格列出所有渠道。
