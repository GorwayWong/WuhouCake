# 员工权限与界面能力

员工可兼任六个岗位：店长 `STORE_MANAGER`、裱花主管 `PASTRY_SUPERVISOR`、前厅主管 `FRONT_DESK_SUPERVISOR`、裱花师 `DECORATOR`、烘焙师 `BAKER`、前厅店员 `FRONT_DESK_CLERK`。岗位权限取并集。店长同时具有 `SUPER_ADMIN` 身份，可管理员工并查询审计。移除店长岗位时，即使只保留旧岗位，系统也会将账号降为 `STAFF`。如果这会撤销最后一位在职管理员，则拒绝修改。系统身份变化撤销旧凭证。

旧 `MANAGER`、`FRONT_DESK`、`PASTRY_CHEF` 标识保留原含义，供未确认的存量账号和历史审计使用；不会自动推断新岗位。逐人确认后通过维护命令迁移，见[订单与账号维护](order-maintenance.md)。新建员工界面仅提供六个新岗位。

后端负责拒绝越权操作和裁剪结构化敏感字段。前端根据当前账号返回的能力调整页面、按钮和信息区块，不需要自行解释岗位名称，也不能用隐藏按钮替代服务端校验。

## 当前账号契约

`GET /api/me` 保留原有账号字段，增加 `data.access`；管理员查询和修改账号返回的账号视图也包含该字段。

```json
{
  "permissions": ["ORDER_READ", "ORDER_PRODUCTION_UPDATE", "ORDER_NOTE_CREATE"],
  "uiCapabilities": ["ORDER_WORKBENCH", "ORDER_PRODUCTION"]
}
```

集合无排序保证。首次改密前或账号已归档时，权限和 UI 能力均为空；首次改密前仍可读取 `/api/me`、修改密码，认证接口保持原有行为。缺失权限默认拒绝，不根据前端传入的岗位、权限或令牌中自报的角色授权。

`permissions` 表示可执行的操作和可读取的数据；`uiCapabilities` 是同一权限集合派生的展示能力。前端可以用操作权限控制按钮，用 UI 能力控制导航和信息区块。页面能力只表示可进入对应功能，订单状态、并发版本、对象归属等业务约束仍由业务用例校验。

| UI 能力 | 展示用途 | 所需权限 |
| --- | --- | --- |
| `ORDER_WORKBENCH` | 日历、工作台、订单查看 | `ORDER_READ` |
| `ORDER_ENTRY` | 新建订单 | `ORDER_CREATE`、`ORDER_CUSTOMER_READ`、`ORDER_AMOUNT_READ` |
| `ORDER_MANAGEMENT` | 订单查询与统计 | `ORDER_REPORT_VIEW` 或以下组合： `ORDER_MANAGEMENT_READ`、`ORDER_CUSTOMER_READ`、`ORDER_AMOUNT_READ`、`ORDER_BUSINESS_DETAILS_READ` |
| `ORDER_CUSTOMER_DETAILS` | 客户信息 | `ORDER_CUSTOMER_READ` |
| `ORDER_BUSINESS_DETAILS` | 下单时间和业绩归属员工等业务资料 | `ORDER_BUSINESS_DETAILS_READ` |
| `ORDER_AMOUNTS` | 金额与付款状态 | `ORDER_AMOUNT_READ` |
| `ORDER_ACTIVITY_LOG` | 完整订单活动记录 | `ORDER_READ`、`ORDER_ACTIVITY_READ`、`ORDER_CUSTOMER_READ`、`ORDER_AMOUNT_READ`、`ORDER_BUSINESS_DETAILS_READ` |
| `ORDER_PRODUCTION` | 制作操作 | `ORDER_PRODUCTION_UPDATE` |
| `CUSTOMER_SUBMISSIONS` | 客户填单处理 | `CUSTOMER_SUBMISSION_PROCESS`、`ORDER_CUSTOMER_READ`、`ORDER_AMOUNT_READ` |
| `CUSTOMER_ENTRY` | 员工填单二维码 | `CUSTOMER_ENTRY_MANAGE` |
| `EMPLOYEE_MANAGEMENT` | 员工账号管理 | `EMPLOYEE_MANAGE` |
| `AUDIT_LOG` | 身份审计 | `AUDIT_READ` |

## 操作权限

`ORDER_PHONE_READ` 允许在订单详情、返回详情的写响应及日历时间轴订单卡读取完整联系电话。日历时间轴也接受 `ORDER_CUSTOMER_READ`。`ORDER_ORDERING_DETAILS_READ` 允许在订单详情及返回详情的写响应中读取下单客户、下单渠道和正式订单创建时间。`ORDER_DELETE` 仅允许店长 `STORE_MANAGER` 带原因删除订单；`ORDER_DELETED_READ` 允许读取、导出已删除订单。恢复需要同时具有 `ORDER_DELETE` 和 `ORDER_DELETED_READ`。删除权限不由取消权限推定。没有已删除读取权限时，未读提醒保留订单号和已读操作，隐藏已删除订单的商品名称和尺寸。

业务 HTTP 接口按请求方法和路径显式授权，未映射的接口或方法返回拒绝。匿名访问受保护接口返回 401；已登录但权限不足返回 403 `FORBIDDEN`。已匹配接口的业务错误继续使用现有错误契约。

| 权限 | 操作范围 |
| --- | --- |
| `ORDER_READ` | 订单详情、日历、工作台、图片读取、SSE 订阅 |
| `ORDER_CREATE` | 新建订单、文本规则解析和辅助识别 |
| `ORDER_EDIT` | 修改岗位可见的订单信息、商品属性、增删商品 |
| `ORDER_OTHER_ONLY_MANAGE` | 配合 `ORDER_READ`，编辑纯其他订单、标记备齐并按现有节点推进至完成 |
| `ORDER_ITEM_EDIT` | 修改商品属性、增删商品 |
| `ORDER_CANCEL` | 取消订单（单岗裱花师除外）；恢复至出胚还需 `ORDER_PRODUCTION_UPDATE` |
| `ORDER_PAYMENT_UPDATE` | 修改付款状态 |
| `ORDER_PRODUCTION_UPDATE` | 制作流程操作 |
| `ORDER_FULFILLMENT_UPDATE` | 自提和配送流程操作（单岗裱花师可退回交接） |
| `ORDER_NOTE_CREATE` | 添加工作备注 |
| `ORDER_IMAGE_UPLOAD` / `ORDER_IMAGE_DELETE` | 上传 / 删除图片 |
| `ORDER_CUSTOMER_READ` | 客户姓名、联系方式、地址等结构化资料；读取客户填单来源还需要 `ORDER_READ`，订单已删除时还需要 `ORDER_DELETED_READ` |
| `ORDER_AMOUNT_READ` | 订单金额、商品价格、会员价和付款状态 |
| `ORDER_BUSINESS_DETAILS_READ` | 订单及商品创建时间、订单创建员工、确认时间和业绩归属员工 |
| `ORDER_ACTIVITY_READ` | 完整订单活动记录；另需 `ORDER_READ` 及客户、金额、业务资料读取权限 |
| `ORDER_REPORT_VIEW` | 在线订单查询与统计，默认授予制作组 |
| `ORDER_MANAGEMENT_READ` | 订单查询与统计；另需客户、金额、业务资料读取权限 |
| `ORDER_EXPORT` | 单笔 XLSX、批量 ZIP，另需客户、金额、业务资料读取权限。单笔 XLSX 还需店长岗位，查询结果导出还需 `ORDER_MANAGEMENT_READ` |
| `CUSTOMER_SUBMISSION_PROCESS` | 客户填单查询、核对、删除；查询和保存还需两项敏感数据读取权限，确认转单还需 `ORDER_CREATE` |
| `CUSTOMER_ENTRY_MANAGE` | 查看和管理本人二维码入口 |
| `CUSTOMER_ENTRY_MANAGE_ALL` | 在具备入口管理权限的前提下，管理其他员工已有入口；不改变入口创建的现有约束 |
| `EMPLOYEE_DIRECTORY_READ` | 员工选项目录 |
| `EMPLOYEE_MANAGE` / `AUDIT_READ` | 员工账号管理及服务器情况 / 身份审计；仅系统超级管理员拥有，不允许在岗位配置中授予 |

客户填单处理继续允许有处理权限的员工协作处理其他入口收到的填单；二维码入口管理仍执行归属校验。公开填单入口要求发码员工在职且具备入口岗位资格，改密状态不影响其已有公开入口。

填单详情在当前账号具备处理与读取权限时加载。详情读取返回 403 或 404 后，页面清除该填单的缓存内容及编辑表单，并显示提示。单独拒绝写操作时重新读取详情来确认读取权限。网络故障和服务暂时不可用时保留当前编辑。

## 岗位权限配置

未配置时，店长具有完整订单资料读取、订单业务操作和已删除查询权限；前厅主管、前厅店员及旧前厅岗位均可从工作台进入“订单查询与统计”，按条件查看全店订单明细和汇总。这些岗位保留资料读取、录单、付款、取消、交接和已删除查询权限，默认不授予 `ORDER_PRODUCTION_UPDATE`，含蛋糕订单的制作操作、工序回退和撤销商品备齐需要制作权限；恢复已取消订单按恢复权限校验。兼任制作或店长时按权限并集计算，显式岗位权限覆盖机制保持不变；删除订单仅授予店长 `STORE_MANAGER`，旧 `MANAGER` 不自动视为店长。裱花主管、裱花师、烘焙师沿用制作组操作权限，但不授予 `ORDER_CUSTOMER_READ`、`ORDER_AMOUNT_READ`、`ORDER_PAYMENT_UPDATE`、`ORDER_BUSINESS_DETAILS_READ`、`ORDER_DELETE`、`ORDER_DELETED_READ`。制作组默认通过 `ORDER_PHONE_READ` 读取客户手机号，通过 `ORDER_ORDERING_DETAILS_READ` 读取下单客户、下单渠道和正式订单创建时间。客户姓名、会员手机号、配送地址、金额与其他经营资料仍需各自权限。制作组（含旧糕点师）默认具有 `ORDER_REPORT_VIEW`，可在线查询全店订单、客户、收付款和员工业绩。订单详情、完整活动日志、报表下载和已删除订单分别校验对应权限。兼任前厅或店长时取权限并集。

资料更正按本次提交的字段检查权限。姓名、会员手机、地址和交接方式要求 `ORDER_CUSTOMER_READ`，业绩归属要求 `ORDER_BUSINESS_DETAILS_READ`。联系电话、下单客户和渠道沿用详情对应的完整或部分读取权限。金额字段还要求 `ORDER_EDIT` 与 `ORDER_AMOUNT_READ`。取货、出品时间仍可按原编辑权限更正。字段混合提交时，任一字段失权会拒绝整次更正。在线报表权限不会授予详情字段的修改权。

返回订单详情的写操作、员工核对填单、确认转单和员工上传订单及填单图片在写入事务中对当前员工加共享行锁，重新核对在职状态、凭证版本和操作所需权限。追加或更正商品时，提交单价、会员价或对应的参考价格还需 `ORDER_AMOUNT_READ` 和 `ORDER_EDIT`、`ORDER_ITEM_EDIT` 两者之一。清空价格也受此限制。没有价格字段的商品修改仍按商品操作权限执行。改岗或归档先提交时按新权限处理，写事务先取得锁时员工变更等待事务结束。图片解码在写事务外完成。拒绝写入后需要重新核对权限并由员工手动重试。

制作人员可以通过 `GET /api/orders/{id}/notes` 阅读工作备注，也可通过 `GET /api/orders/{id}/notes/{noteId}` 查看单条全文。两个接口都要求 `ORDER_READ`，只返回 `NOTE`，不返回订单创建或字段修改快照。制作、备注、图片等写操作仍使用各自操作权限。

裱花师 `DECORATOR` 岗位不授予 `ORDER_EDIT` 或 `ORDER_ITEM_EDIT`，显式岗位配置也遵循此限制。单岗裱花师可以按制作权限标记商品完成。兼岗员工仍可通过其他岗位取得商品维护权限。含蛋糕订单的商品写入接口接受 `ORDER_EDIT` 或 `ORDER_ITEM_EDIT`，同时校验订单状态及报价权限。

取消订单接口拒绝仅担任裱花师的账号。兼岗账号按合并后的 `ORDER_CANCEL` 授权。恢复已取消订单至出胚需要同时具有 `ORDER_CANCEL` 和 `ORDER_PRODUCTION_UPDATE`，默认授权下单岗裱花师可以恢复。

含蛋糕订单由其他具备交接权限的岗位确认送达或确认自提。退回交接仍使用 `ORDER_FULFILLMENT_UPDATE`，退回装饰仍使用 `ORDER_PRODUCTION_UPDATE`。

所有默认岗位（含旧岗位）均有 `ORDER_OTHER_ONLY_MANAGE`。当订单的全部有效商品均为「其他」时，可编辑商品与岗位可见的订单资料，按出胚、夹层、抹面、装饰逐步推进，勾选商品备齐后完成装饰，再按交接方式确认自提或送达。仅凭这项权限编辑的员工只能追加「其他」商品或将其修改为「其他」。所有可读单员工均可推进和回退纯其他订单的制作节点，可勾选或撤销商品备齐，也可从待交接退回装饰。已移除的蛋糕不计入判断。商品状态、付款、价格、回退、取消及订单版本仍按各自规则校验。

通过 `wuhoucake.authorization.job-permissions` 覆盖具体岗位的完整权限集合。非 `STORE_MANAGER` 岗位配置 `ORDER_DELETE` 会在启动时被拒绝；仅有 `SUPER_ADMIN` 身份不会获得订单删除权限。配置只影响列出的岗位，未列出岗位保留上述默认值；空集合表示该岗位不提供业务权限。多岗位按并集计算，因此只收窄一个兼任岗位不会撤销另一个岗位授予的权限。

下面示例将制作岗位限制为查看制作相关订单信息、操作制作流程、添加工作备注。它展示了后端差异化能力，不会自动修改部署配置。

```yaml
wuhoucake:
  authorization:
    job-permissions:
      DECORATOR:
        - ORDER_READ
        - ORDER_PHONE_READ
        - ORDER_ORDERING_DETAILS_READ
        - ORDER_PRODUCTION_UPDATE
        - ORDER_NOTE_CREATE
```

配置在启动时绑定并校验；未知岗位、未知权限、为岗位授予系统管理权限均阻止启动。修改配置需要重启服务，各实例应使用一致配置。账号岗位调整则在下次认证请求中即时生效，不要求重新登录。

## 数据与会话边界

订单详情及所有返回订单详情的写接口统一应用权限投影。写响应先按写入事务锁定的员工权限裁剪，再按请求进入时的权限裁剪，只有两次均允许的字段才可见。原请求重试命中已有订单时也按当前权限返回。没有完整客户读取权限时，配送地址返回 `null`；部分授权时，客户对象按 `ORDER_PHONE_READ` 返回 phone，按 `ORDER_ORDERING_DETAILS_READ` 返回 buyerName，其他字段为 `null`。两项部分读取权限均无时客户对象为 `null`；没有金额读取权限时，付款状态、付款时间 `paidAt`、订单金额、单价和会员价返回 `null`；没有业务资料读取权限时，商品创建时间、订单创建员工、确认时间及业绩归属员工返回 `null`。订单创建时间仅在有业务资料或下单资料读取权限时返回。日历中的付款状态和电话尾号，以及工作台中的客户、地址和价格也使用相应权限。计划出品时间始终保留在制作资料中。

完整活动记录可能包含历史字段快照，因此同时要求客户、金额和业务资料读取权限；导出亦检查这三项权限，在线查询统计允许单独授予 `ORDER_REPORT_VIEW`，客户填单明细检查客户和金额读取权限。自由文本备注、商品属性和图片属于制作资料，不进行内容识别或自动脱敏；业务录入时应将客户和金额资料放在对应结构化字段。

JWT 仍只携带账号、会话和凭证版本。每个请求重新验证数据库账号和 Redis 会话，计算当前有效权限后再授权，不把岗位权限冻结进令牌。SSE 在建立连接和发送前重新验证读取权限；权限消失时关闭连接，不继续推送事件。

## 扩展与验证

新增操作时，在 `EmployeeAccess.Permission` 增加稳定权限码，显式映射 HTTP 方法和路径，按需补充 UI 能力及岗位授予规则。新权限不会自动进入默认岗位授权。新增敏感返回字段时，必须同步扩展 `OrderViewAccess` 或为相关接口设置数据权限；所有返回订单详情的路径均应使用该投影。新增岗位时同步更新身份枚举、请求校验、岗位策略和对应测试，不授予未定义岗位隐式权限。

前端读取 `access` 控制付款汇总、付款筛选、业务资料、财务查询与导出入口。没有业务资料读取权限的订单读取员工使用制作视图：工作台仅显示首项商品的款式图片和尺寸、蛋糕胚摘要，出品时间集中在左侧准确分钟时间轴展示；统计区仅显示当日蛋糕胚统计。详情页继续突出制作参数、计划出品时间及特殊要求，工作备注默认折叠。客户端应在权限变化后重新获取 `/api/me`，业务状态导致的操作限制仍需遵守。周历汇总契约见[出货付款汇总](shipping-payment-summary.md)。

验证覆盖权限配置绑定、多岗位并集、系统身份隔离、首次改密限制、敏感字段裁剪、HTTP 越权拒绝、SSE 失权关闭，以及真实数据库和会话下岗位调整后的即时权限变化。

```bash
./mvnw -pl WuhouCake-bootstrap -am verify
./mvnw -pl WuhouCake-bootstrap -am -Pintegration \
  -Dit.test=IdentityIT,OrderIT,WorkflowManagementIT,CustomerSubmissionIT \
  -Dfailsafe.failIfNoSpecifiedTests=false verify
```

集成测试使用独立临时 schema 和 Redis 命名空间，连接参数见 `WuhouCake-bootstrap/src/main/resources/application-integration.yml`。

录单和详情登记或撤销付款同时要求 `ORDER_AMOUNT_READ` 和 `ORDER_PAYMENT_UPDATE`。新建、追加和修改时提交订单或商品的结构化价格字段要求 `ORDER_AMOUNT_READ`。权限不足返回 403。原价、会员价和支付方式随金额读取权限一起投影；无金额权限不会获得这些字段。
