# 青禾人事 JavaScript SDK

版本 1.6.0，对接青禾人事开放接口 v1。适合 Node.js 20 及以上的服务端集成，使用 ESM、原生 fetch 与 AbortSignal，不依赖第三方运行时包。附带 TypeScript 声明及 [类型示例](./example.ts)。

## 安装与授权

在第三方项目内通过本地目录安装。包名用于本地导入，未发布到公共 npm 仓库。

```sh
npm install /绝对路径/qinghe-hr/sdk
```

也可以在本目录执行 `npm pack`，将生成的 `qinghe-hr-sdk-1.6.0.tgz` 交给集成方，再由对方执行 `npm install ./qinghe-hr-sdk-1.6.0.tgz`。

由管理员在系统内创建应用密钥，绑定专用账号，勾选所需权限。有效期以北京时间为准，可选择明天至 365 天后，包含到期当天。系统仅在创建时返回一次完整密钥。将其保存在服务端密钥库，由运行环境注入 `QH_TOKEN`。不要写进网页、移动端包、源码、日志或命令历史。

在服务器环境设置 `QH_BASE_URL` 指向青禾服务根地址，如 `https://hr.example.com`。允许带反向代理前缀，如 `https://example.com/hr`。SDK 自动追加 `/api/v1`，拒绝跳转，仅允许回环地址使用 HTTP，例如本机 `http://127.0.0.1:4173`。

## 首次读取

下面示例需要 `employees:read` 与 `attendance:read`。作为 .mjs 文件运行。

```js
import { QingheClient } from '@qinghe/hr-sdk'

const client = new QingheClient({
  baseUrl: process.env.QH_BASE_URL,
  token: process.env.QH_TOKEN,
  timeoutMs: 15000
})

const identity = await client.me()
console.log(identity.name, identity.role, identity.expires)
const page = await client.list('employees', { page: 1, pageSize: 50 })
console.log('当前授权可读取的员工数', page.total)

let hours = 0
for await (const item of client.iterate('attendance', { month: '2026-12', pageSize: 200 })) {
  hours += item.hours
}
console.log('当月工时合计', hours.toFixed(2))
```

`me()` 返回应用名、绑定账号、角色、权限和有效期。每次请求重新检查密钥与绑定账号的当前权限。绑定账号调整岗位时，请重新核查可见范围。账号被停用、离职、密钥过期或撤销后将无法继续调用。

`list(resource, params)` 返回 `{data, total, page, pageSize}`。`page` 从 1 开始，默认每页 50 条，最多 200 条。`iterate(resource, params)` 从指定页逐条产出，翻至最后一页后终止。分页期间数据可能发生变化，批量同步时按记录 id 去重。

| 资源 | 附加筛选 | 对应内容 |
| --- | --- | --- |
| attributes | 可选 employeeId | 已允许外部读取且有值的档案扩展字段 |
| departments | 无 | 部门 |
| employees | 无 | 员工档案，排除手机号及基本工资 |
| shifts | 无 | 班次 |
| attendance | month 必填，可选 employeeId | 月考勤 |
| attendanceDetails | month 必填，可选 employeeId | 跨日偏移、异常 flags 和 workMinutes |
| workflows | 可选 requestId、employeeId | 审批节点、版本、生效状态 |
| leaveAccounts | 可选 employeeId | 额度、待批占用与可用天数，主管及员工仅限本人 |
| requests | 可选 employeeId | 申请及当前审批状态 |
| reviews | 可选 employeeId | 绩效目标、自评和反馈 |
| payroll | 可选 employeeId、month | 工资单，只有绑定管理员账号才能授权 |
| records | 可选 employeeId、app、recordId | 应用台账，app 为应用 id |
| apps | 无 | 当前角色可见且未归档的应用定义 |

读取每种资源需要对应的 `资源名:read`。年份范围为 1900 至 2199。月份使用 YYYY-MM，日期使用 YYYY-MM-DD，时间使用 HH:mm。`employeeId` 为员工档案的 `id`，请勿填入展示用工号 `code`。应用扩展字段可通过 `apps` 返回的 `extra` 数组获取，每项包含字段键、中文标签及数据类型。

自建应用可返回正整数 version 和 fieldRules。extra 中的 text 字段若有对应 options 列表则为单选。非必填字段未填写时，记录中可省略该属性。

## 读取获授权的档案扩展字段

应用需持有独立的 `attributes:read`，字段必须由管理员明确允许外部读取。人事私有、已归档、未填及超出当前角色范围的值均不返回。接口只读，按 employeeId 和 fieldId 二元组识别值。示例仅读取某人的布尔字段，不输出内容。

```js
async function flags(client, employeeId) {
  const result = new Map()
  for await (const item of client.iterate('attributes', { employeeId })) {
    if (item.kind === 'boolean') result.set(item.fieldId, item.value)
  }
  return result
}
```

`retired` 标识已停用的历史选项。字段规则版本 fieldVersion 和个人值版本 version 独立更新。结果消失可能是撤销授权或归档，接入方需按当前授权重建可见集合，不得继续展示旧值。

## 提交待审批申请

需要 `requests:write`，在已创建 client 的服务端程序中调用。以下函数由调用方传入已持久化的业务单号，示例本身不会发起申请。

```js
async function submitOvertime(employeeId, date, orderId) {
  const receipt = await client.createRequest({
    employeeId,
    type: '加班',
    startDate: date,
    hours: 2,
    reason: '月底盘点'
  }, 'overtime-' + orderId)
  return receipt.data.id
}
```

通用必填字段包括 `employeeId`、`type`、`startDate`、`reason`。其它字段如下。

| type | 业务字段 |
| --- | --- |
| 请假 | 可选 endDate，默认当日，按整日处理 |
| 加班 | hours，0 以上至 24 |
| 补卡 | inTime、outTime 至少填写一项 |
| 晋升 | 必填 targetLevel，可选 targetPosition |
| 调岗 | 必填 targetDepartment，填部门名称，可选 targetPosition、targetLevel |
| 转正、离职 | 无额外字段 |

第二个参数为幂等键，长度 8 至 100，支持英文字母、数字、点、下划线和短横线。首次成功返回 `{data:{id,status:'待审批'},replayed:false}`。若响应途中断开，使用**同一应用密钥、原幂等键和完全相同的请求内容**重试。命中原记录时 replayed 为 true，返回原提交回执。此状态代表提交时刻，查询最新审批结果请使用 requests 列表。复用原键提交不同内容将返回 409。轮换密钥前先核对所有结果未定的申请，以免出现重复提交。

密钥管理和审批决定由管理员或有权限的主管在系统中办理。审批决定保留在系统内。撤回、销假须单独授权。撤销密钥会停止后续访问，已提交的申请仍保留。

## 按排班请假

授权 `leaveCalendar:read` 后，可在只读示例运行前设置 `QH_EMPLOYEE_ID`、`QH_START_DATE`、`QH_END_DATE` 试算应扣天数。全为排休日期时无需提交。未排班按默认班次计算，周末不自动跳过。申请跨排休日期时务必传入确认摘要，否则终审会被拦截。摘要过期后需重新确认。以下片段中 confirm 由接入方实现，向申请人展示应扣天数、分钟和排休日，并等待确认。

```js
async function requestLeave(client, period, leaveId, reason, key, confirm) {
  const preview = await client.leaveCalendar(period) // employeeId, startDate, endDate
  if (!preview.days || preview.conflicts.length || !(await confirm(preview))) return
  return client.createRequest({ ...period, type: '请假', leaveId, reason, calendarToken: preview.token }, key)
}
```

```python
def request_leave(client, period, leave_id, reason, key, confirm):
    preview = client.leave_calendar(**period)
    if not preview["days"] or preview["conflicts"] or not confirm(preview):
        return
    row = dict(**period, type="请假", leaveId=leave_id, reason=reason, calendarToken=preview["token"])
    return client.create_request(row, key)
```

## 审批进度与额度

`client.leavePolicy()` 返回支持的 kinds 和要求额度的 quotaKinds。使用 `leaveAccounts:read` 查询额度，确定 due 覆盖整个假期。提交请假时传 `leaveId` 并建议附带账户当前版本 `leaveVersion: account.version`（账户被编辑则返回 409）消耗额度，或传 `leaveKind` 申请无需额度的假种，不要同时传两者。`client.attendanceFormats()` 返回考勤 CSV 列名映射及北京时间时区，需要 `attendanceDetails:read`。

使用 `client.list('workflows',{requestId})` 查看 status、stage、version 和 effect。双级审批在 stage 变为 hr 后仍待终审。人事通过后 effect 仍可能为待生效、需复核。申请撤回使用 `client.withdraw({id,version,reason},key)`，要求 canWithdraw 以及 requests:withdraw 权限。管理员可用 `client.cancelLeave({id,version,reason},key)` 整单撤销他人已通过的请假，必须填原因并具备 requests:cancelLeave。两者都需要 workflows:read。每项写操作使用独立幂等键。

## 增量同步

需要 `changes:read` 和目标资源读取权限。支持部门、员工、班次、考勤、考勤明细、申请、审批进度、假期额度。考勤按月同步。按当前授权比较最新值，中间变化可能合并。每个密钥、资源及月份只能有一个串行消费者。首次省略 cursor 会重置并重建全量，请先写入独立临时表，完成后替换。每次保存 nextCursor，包括空页和最后一页。响应丢失可从上个游标重算，409 过期时完整重建。每密钥最多 24 个通道，闲置 30 天失效，每通道最多 25,000 行。

```js
async function sync(client, month, cursor, commit) {
  for await (const page of client.changePages('attendanceDetails', { month, cursor, pageSize: 200 })) {
    // 下游在同一事务中按 id 覆盖 upsert、移除 remove，并保存进度
    await commit(page.data, page.nextCursor)
  }
}
```

## Python 3.9+ 标准库客户端

在青禾开放接口页面另行下载 qinghe.py 和 example.py，在相同目录执行 `python3 -B example.py`。只读样例使用同样的 QH_BASE_URL 和 QH_TOKEN。JavaScript 安装后可执行 `node node_modules/@qinghe/hr-sdk/example.mjs`。

```python
import os
from qinghe import QingheClient

client = QingheClient(os.environ["QH_BASE_URL"], os.environ["QH_TOKEN"])
print("当前角色", client.me()["role"])
for row in client.iterate("workflows", page_size=100):
    if row["effect"] == "需复核":
        print("需复核的申请", row["id"])
```

方法包括 me、list、iterate、changes、change_pages、leave_calendar、leave_policy、attendance_formats、create_request、withdraw、cancel_leave。分页使用 page_size，其他 API 业务字段如 employeeId 和 requestId 保留原名。Python 的 QingheError 提供 status 和 retry_after_seconds。

## 异常处理

服务端业务错误抛出 `QingheError`，可读取 `status` 及中文 `message`。400 请核对参数，401 请核对绑定账号和密钥有效期，403 请检查授权范围，404 请核对服务路径，409 请确认幂等冲突或业务冲突，429 请按 retryAfterSeconds 的秒数等待后重试，500 请联系服务管理员。若服务返回异常结构，SDK 也会抛出 QingheError 并保留 HTTP 状态。客户端输入错误为 TypeError 或 RangeError，网络故障和超时保留原生异常。每枚密钥每 60 秒限 120 次调用。默认超时 15 秒，SDK 不会自动重试。

## 源码仓库验证

在源码仓库的 sdk 目录执行 `npm test` 可运行无网络的客户端测试。安装青禾项目根目录的依赖后，执行 `node smoke.mjs` 会启动本地临时服务与内存数据库，在测试中签发并撤销密钥，依次验证读取、分页、申请、重复提交和权限。该脚本使用青禾后端要求的 Node.js 版本，与服务端及客户端测试文件一起排除在分发包外。

## 主动拉取业务事件

签发独立密钥选择 `events:workflows` 后，从签发点开始拉取审批变动。另有 departments、employees、attendance、reviews、training、payroll 主题，各自单独授权，工资仅管理员。事件只有序号、时间、类型、资源编号和版本。读取业务详情需要额外权限。

```js
async function poll(client, persist) {
  const page = await client.events('workflows', { pageSize: 100 })
  if (page.receipt) {
    // persist 在本地同一事务内按来源、主题与 seq 去重，提交后才返回。
    await persist(page.data)
    await client.ackEvents('workflows', page.receipt)
  }
  return page.hasMore
}
```

每个主题使用一个消费者。空页也可能带回执，需要确认才能推进。未确认的页会按当前权限重发，最近一次成功确认可安全重试。用 `client.events('workflows', {after: 0})` 只读重放，下一页将 after 设为 nextAfter。全库最多约 10 万条、最长 30 天。普通拉取收到 409 时，应先人工核实缺口并对账，再显式使用 `{recover: true}` 跳到仍可用的最早位置。每分钟每密钥 120 次，空闲时等待 30 至 60 秒再拉取。详见服务端开放接口指南。

## 半班试算

1.4 起，`leaveCalendar` 和 Python 的 `leave_calendar` 可传入 `leavePart`。整班可省略。前半班为 `first`，后半班为 `last`，必须使用同一开班日期作为起止日。夜班以开班日记账。显示 `segment.label` 和所扣天数，等待员工确认后再提交，申请同时带上相同 `leavePart` 和 `calendarToken`。无排班时系统使用员工默认班次。休息日没有应扣时段。

```js
const half = {employeeId, startDate: date, endDate: date, leavePart: 'first'}
const preview = await client.leaveCalendar(half)
if (preview.days === 0.5 && !preview.conflicts.length && await confirm(preview)) {
  await client.createRequest({...half, type:'请假', leaveKind:'事假', reason, calendarToken:preview.token}, key)
}
```

Python 同样传入 `client.leave_calendar(**half)` 和 `client.create_request({**half, "type": "请假", "calendarToken": preview["token"], "reason": reason}, key)`。读取 `workflows.days` 请用小数类型，`workflows.leavePart`、`attendanceDetails.leavePart` 未涉及半班时为 null。单日仅允许一份有效假单，同日暂不混报加班。不要以四小时替代所有班次的半班。
## 设备网关接入

v1.5 新增考勤机定向打卡。管理员在「开放接口」新建密钥，选择实际负责的管理员账号和「考勤机」用途。此用途只勾选 `attendance:import`，不含读取员工档案或下载考勤明细。它可按工号为全公司补入打卡并会反馈工号是否有效，只交给可信的考勤服务端。建议每个接入网关单独签发。账号降权、停用、离职或令牌撤销后停止写入。

1. 将打卡方向规范为 IN 或 OUT。工号保留前导零，设备时间转换为北京时间，格式 YYYY-MM-DD HH:mm 或 YYYY-MM-DD HH:mm:ss。按事件实际发生日传入，记录按分钟入账，不接受将来的时刻。每批 1 至 1,000 条。仅发送工号、时间、方向三项，不传照片、指纹或定位。
2. POST /punches/preview 的 JSON 正文是 `{"punches":[{"code":"QH0012","stamp":"2026-12-02 08:00:00","kind":"IN"}]}`。此为格式示例。预检会登记操作日志，不改正式考勤。返回的 count 是待写入的开班人日，duplicates 为本批重复事件数，unchanged 为完全相同的人日。errorCount 非零时，errors 最多列 50 条，index 从 1 开始。工号无效、冲突、已休息或锁月时要核对原记录。请求格式或时间错误会直接返回 400。
3. 确认新增条数并检查异常后，再 POST /punches。正文使用原顺序的 punches 和上次返回的 previewId。值为 null 时不应提交。预检编号绑定这枚密钥，有效十分钟，过期时间 expiresAt 使用含 Z 的 UTC 时间。提交头 `Idempotency-Key` 使用 8 至 100 位字母、数字、点、下划线或短横线，代表唯一业务批次。
4. 首次提交成功是 201。网络中断应带原编号、原正文和原幂等键重试。200 表示已处理，返回原回执，不能再累计一次。回执保留至密钥到期日，过期密钥不能查询。409 说明预检过期、数据变动或幂等冲突，先查已处理批次再决定是否重做。存在冲突时整批回滚，不能覆盖原打卡。
5. 夜班以开班日归属，根据已排班或员工默认班次判定次日下班。超长加班、相邻班次间隔很短、缺失方向、跨日班次异常等情况需要对照实际班表人工核查。日常文件也可走「考勤管理 → 导入」的逐日数据入口。使用本机服务端测过模拟网关，具体品牌协议、设备校时、断网缓存和实机识别效果需另行联调。

JavaScript 使用 `await client.previewPunches(punches)` 和 `await client.submitPunches(punches, previewId, key)`。Python 使用 `client.preview_punches(punches)` 和 `client.submit_punches(punches, preview_id, key)`。两者均返回原回执 data 及 replayed 布尔值。SDK 不自动提交预检结果。

## 指定应用范围与升级

- 「开放接口」中可按组织同步、假期试算、指定业务应用、考勤机、事件订阅选择起始权限，仍可逐项调整。签发时选择应用目录或应用记录后，须在页面勾选具体应用。未选择的应用和以后新增的自建表单不会自动开放。
- 绑定员工不可变更。签发角色是权限上限，降权按实时角色收窄，后续升职不会超过签发上限。以部门主管身份签发的密钥在调离原部门后暂停，部门改名不影响原有业务范围。事件订阅另有更严格的变更重签规则。
- GET /me 中可选字段 appIds 仅用于 apps 和 records。出现数组表示仅可查询这些已授权且当前可见的应用编号，空数组表示当前无可读应用。已归档的自建表单不能读取。指定未授权 app 查询 records 返回 403。应用范围不限制已另行授权的假期、工资、事件、考勤等接口。
- 已签发的旧密钥和内部兼容签发接口未传 appIds 时，没有额外的应用限制，仍按账号与资源权限读取，包括未来新建的可见应用。管理页会提示这些令牌。建议逐一核对，先新建最小权限令牌，验证调用方切换成功，再撤销旧令牌。升级前没有原始签发角色的数据以首次升级时的实际角色建立上限。

## ERP 建单与状态回查

1.6 新增单应用建单。用「ERP 建单」模板取得专用令牌，仅授予 apps:read、records:read、records:create，并绑定一个可写自建应用。该令牌可以读取账号在此应用中的全部可见记录，包含内部创建的记录。向不同业务方开放时要分开应用和账号。不能编辑任何原生业务或更新已有单据。

```js
const { data: [form] } = await client.list('apps')
// 先人工核对 form.id、version、extra 和 fieldRules，并在来源系统保存已审核的 row 与 key。
const { data, replayed } = await client.createRecord(row, key)
const { data: [current] } = await client.list('records', { recordId: data.id })
```

在含 index.js 的目录，使用 QH_BASE_URL 和 QH_TOKEN 运行 `node erp.mjs` 只显示表单。按当前定义准备 order.json，将以下示例中的编号、日期和字段改为实际值。示例应用依次定义了配送区和箱数。employeeId 使用已核对的内部员工编号。未填写的可选项应省略，数字传 JSON 数字。不要传入状态、回复、记录编号或其他未定义属性。

```json
{"key":"warehouse-A-dispatch-20270115-007","row":{"app":"custom-example","appVersion":1,"employeeId":"e12","title":"物料配送","due":"2027-01-15","field0":"东区","field1":5}}
```

仅在确认后执行 `node erp.mjs --submit order.json`。Python 对应 `client.create_record(row, key)` 和 `client.list("records", recordId=receipt["data"]["id"])`，在下载的 qinghe.py 与 erp.py 所在目录执行 `python3 erp.py --submit order.json`。

key 在同一绑定员工和应用内唯一，换钥仍有效，多个来源系统请使用不同流水前缀。成功重试返回原回执和 replayed=true，不会覆盖已处理的单据。超时沿用原键与原始内容重试。409 要核对原单、版本和人员状态，不应自动改版本或换键。权限变化或应用归档可能导致查不到原单，请先人工对账。

## 向另一套系统移交已授权数据

本包含 `transfer.mjs`。在 macOS 或 Linux 的 Node.js 24 及以上环境，进入含此文件和 index.js 的目录。只用受信任的青禾服务根地址 QH_BASE_URL，配合服务端机密环境变量 QH_TOKEN，不要将令牌写进命令行。先为目标系统新建专用、短期、只读、最小范围的密钥。工具仅通过 /me 和已授权的分页 GET 读取，结果是明文个人信息。先在隔离环境用测试资料演练。

下例仅需 departments:read 与 employees:read。预览不生成数据文件，服务器仍会登记读取。请核对角色、名册行数及交接目的。将返回的 preview 字符串赋给 PLAN，专用目录应在项目外、受磁盘保护。mkdir 只需首次执行。

```sh
umask 077
mkdir -m 700 "$HOME/qh-transfer"
node transfer.mjs preview departments,employees -
node transfer.mjs export departments,employees - "$PLAN" "$HOME/qh-transfer"
```

成功时 directory 指向全新目录。将整个目录通过受保护的渠道交付，并将 manifest 字段返回的 64 位校验值单独交给接收人。接收端以当前用户私有权限保存目录和文件，将目录绝对路径和校验值赋给 FOLDER 与 CHECKSUM，可在无令牌、无网络的环境运行以下命令。

```sh
node transfer.mjs verify "$FOLDER" "$CHECKSUM"
```

验证结果包含 verified、文件数与总记录数。逐文件核对 manifest.json 的 rows、bytes、sha256。文件是 UTF-8 的 NDJSON，每行一个 JSON 对象，空表为零字节。额外文件（包括系统生成的隐藏文件）、权限太宽、缺文件、改动、硬链接或清单不符会导致拒收。校验值能帮助发现改动，不能代替来源身份验证。整个交接目录含明文数据，不要放入网页目录、公共网盘或代码库。

- 用 `node transfer.mjs --help` 看 13 种可选资源。attendance、attendanceDetails、payroll 必须按月选择，如 `node transfer.mjs preview attendanceDetails 2026-12`。其他资源始终按当前绑定账号和应用的全部可见范围读取，月份不会过滤其他资源。只需部分人员时应使用限定的账号，或自行用 SDK 和相应筛选项。
- 预览与正式输出各遍历一次全部所选记录，按 200 行分页。遇到 429 时按服务端提示重试，单次等待至多 60 秒、每个请求最多重试两次。绑定身份、角色、资源顺序、服务地址、内容或读取顺序有变化时应重新预览。数据频繁变化时请安排短暂停写窗口。两次核对不提供跨资源的数据库事务快照。
- 导出进程只会清理本次新建的失败目录。断电或强制结束后如有不完整目录，须隔离处理。交接后按企业要求清理已完成目录、撤销临时令牌、记录责任人和接收回执。全库恢复应使用原有的备份和恢复流程，不能用这套业务文件恢复登录、材料附件、审批全历史或系统配置。
