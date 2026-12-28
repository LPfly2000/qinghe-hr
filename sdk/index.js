// Only callers of the public /api/v1 endpoints belong in the SDK.
// Administrator key provisioning uses the separate session-authenticated console.
export const eventResources = Object.freeze([
  'departments',
  'employees',
  'attendance',
  'workflows',
  'reviews',
  'training',
  'payroll',
])
export const syncResources = Object.freeze([
  'departments',
  'employees',
  'shifts',
  'attendance',
  'attendanceDetails',
  'requests',
  'workflows',
  'leaveAccounts',
])
const filters = new Map([
  ['attributes', ['employeeId']],
  ['workflows', ['employeeId', 'requestId']],
  ['leaveAccounts', ['employeeId']],
  ['attendanceDetails', ['month', 'employeeId']],
  ['departments', []],
  ['employees', []],
  ['shifts', []],
  ['attendance', ['month', 'employeeId']],
  ['requests', ['employeeId']],
  ['reviews', ['employeeId']],
  ['payroll', ['month', 'employeeId']],
  ['records', ['employeeId', 'app', 'recordId']],
  ['apps', []],
])

export const listFilters = Object.freeze(
  Object.fromEntries([...filters].map(([k, v]) => [k, Object.freeze(v)])),
)
function queryFor(resource, params) {
  const fields = filters.get(resource)
  if (!fields) throw new TypeError('未知的资源名称')
  const { page = 1, pageSize = 50 } = params
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000000)
    throw new RangeError('page 须为 1 到 10 亿之间的整数')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200)
    throw new RangeError('pageSize 范围为 1 到 200')
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  for (const [key, value] of Object.entries(params)) {
    if (key === 'page' || key === 'pageSize' || value === undefined) continue
    if (!fields.includes(key)) throw new TypeError('此资源不支持指定的筛选项')
    if (typeof value !== 'string' || !value.trim() || value.length > 80)
      throw new TypeError('筛选值须为 1 至 80 位的字符串')
    query.set(key, value)
  }
  if (
    (['attendance', 'attendanceDetails'].includes(resource) || query.has('month')) &&
    !/^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(query.get('month'))
  ) {
    throw new TypeError('请使用 YYYY-MM 格式的月份（1900 至 2199 年）')
  }
  return query
}

function checkPunches(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>1000 || !rows.every(p=>p&&Object.keys(p).length===3&&
    typeof p.code==='string'&&p.code.trim()&&typeof p.stamp==='string'&&['IN','OUT'].includes(p.kind)))
    throw new TypeError('请传入 1 至 1000 条工号、时间和方向齐全的打卡')
}
export class QingheError extends Error {
  constructor(status, message, retryAfterSeconds) {
    super(message)
    this.name = 'QingheError'
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export class QingheClient {
  #base
  #token
  #timeout
  constructor({ baseUrl, token, timeoutMs = 15000 }) {
    const url = new URL(baseUrl)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
    ) {
      throw new TypeError('baseUrl 请使用 HTTPS 服务根地址，只有本地回环地址允许 HTTP')
    }
    if (typeof token !== 'string' || !/^qh_[!-~]+$/.test(token))
      throw new TypeError('请提供有效的青禾应用密钥')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
      throw new RangeError('timeoutMs 超出范围')
    this.#base = url.href.replace(/\/+$/, '') + '/api/v1/'
    this.#token = token
    this.#timeout = timeoutMs
  }

  async #send(path, body, key) {
    const headers = { Authorization: 'Bearer ' + this.#token, Accept: 'application/json' }
    const post = body !== undefined
    if (post) {
      headers['Content-Type'] = 'application/json'
      if (key !== undefined) headers['Idempotency-Key'] = key
    }
    const response = await fetch(this.#base + path, {
      headers,
      method: post ? 'POST' : 'GET',
      body: post ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(this.#timeout),
    })
    let json
    try {
      json = await response.json()
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      throw new QingheError(response.status, '响应不是 JSON，请检查服务地址')
    }
    if (!response.ok) {
      const after = Number(response.headers.get('Retry-After'))
      throw new QingheError(
        response.status,
        typeof json?.error === 'string' ? json.error : '请求未完成',
        Number.isSafeInteger(after) && after > 0 ? after : undefined,
      )
    }
    if (json?.data == null) throw new QingheError(response.status, '响应缺少 data 字段')
    return { json, status: response.status }
  }

  async events(resource, options = {}) {
    if (
      !eventResources.includes(resource) ||
      Object.keys(options).some((k) => !['after', 'pageSize', 'recover'].includes(k))
    )
      throw new TypeError('无效的事件主题或选项')
    const { after, pageSize = 50, recover = false } = options
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200 || typeof recover !== 'boolean')
      throw new RangeError('请核对分页或恢复选项')
    const query = new URLSearchParams({ resource, pageSize: String(pageSize) })
    if (after !== undefined) {
      if (!Number.isSafeInteger(after) || after < 0 || recover)
        throw new RangeError('重放序号无效或与恢复冲突')
      query.set('after', String(after))
    }
    if (recover) query.set('recover', 'true')
    const { json, status } = await this.#send('events?' + query)
    if (
      !Array.isArray(json.data) ||
      !Number.isSafeInteger(json.nextAfter) ||
      typeof json.hasMore !== 'boolean' ||
      !(json.receipt === null || typeof json.receipt === 'string')
    )
      throw new QingheError(status, '事件响应异常')
    return json
  }
  async ackEvents(resource, receipt) {
    if (
      !eventResources.includes(resource) ||
      typeof receipt !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(receipt)
    )
      throw new TypeError('请提供有效的主题与回执')
    return (await this.#send('events/ack', { resource, receipt })).json.data
  }

  async previewPunches(punches) {
    checkPunches(punches)
    const { json, status } = await this.#send('punches/preview', { punches })
    if (!Array.isArray(json.data.errors) || !Number.isInteger(json.data.errorCount) ||
        !(json.data.previewId === null || typeof json.data.previewId === 'string'))
      throw new QingheError(status, '设备预检响应异常')
    return json.data
  }
  async submitPunches(punches, previewId, idempotencyKey) {
    checkPunches(punches)
    if (typeof previewId !== 'string' || !/^[0-9a-f-]{36}$/.test(previewId)) throw new TypeError('请提供有效的预检编号')
    if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9._-]{8,100}$/.test(idempotencyKey))
      throw new TypeError('请提供有效的幂等键')
    const { json, status } = await this.#send('punches', { punches, previewId }, idempotencyKey)
    if (json.data.previewId !== previewId || !Number.isSafeInteger(json.data.count))
      throw new QingheError(status, '打卡提交回执异常')
    return { data: json.data, replayed: status === 200 }
  }
  async createRecord(row, idempotencyKey) {
    if (!row || typeof row.app !== 'string' || !row.app.startsWith('custom-') ||
        !Number.isSafeInteger(row.appVersion) || row.appVersion < 1)
      throw new TypeError('请指定自建应用和当前版本')
    if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9._-]{8,100}$/.test(idempotencyKey))
      throw new TypeError('请提供有效的幂等键')
    const required = ['employeeId', 'title', 'due']
    const common = ['app', ...required, 'detail']
    if (!required.every(k => typeof row[k] === 'string' && row[k].trim()) ||
        !Object.entries(row).every(([k, v]) =>
          k === 'appVersion' || (common.includes(k) && typeof v === 'string') ||
          (/^field(?:[0-9]|1[01])$/.test(k) && (typeof v === 'string' || Number.isFinite(v)))))
      throw new TypeError('请提供建单必填项，只传入允许的表单字段')
    const { json, status } = await this.#send('records', row, idempotencyKey)
    const { data } = json
    if (![200,201].includes(status) || typeof data.id !== 'string' || !data.id ||
        data.app !== row.app || data.appVersion !== row.appVersion)
      throw new QingheError(status, '建单回执异常')
    return { data, replayed: status === 200 }
  }
  async me() {
    return (await this.#send('me')).json.data
  }

  async list(resource, params = {}) {
    const query = queryFor(resource, params)
    const { json, status } = await this.#send(resource + '?' + query)
    if (
      !Array.isArray(json.data) ||
      !Number.isSafeInteger(json.total) ||
      json.total < 0 ||
      json.page !== Number(query.get('page')) ||
      json.pageSize !== Number(query.get('pageSize'))
    ) {
      throw new QingheError(status, '分页响应与请求不匹配')
    }
    return json
  }

  async *iterate(resource, params = {}) {
    const options = { ...params }
    let page = options.page ?? 1
    for (;;) {
      const result = await this.list(resource, { ...options, page })
      yield* result.data
      if (!result.data.length || page * result.pageSize >= result.total) break
      page++
    }
  }

  async leaveCalendar(params) {
    const { employeeId, startDate, endDate, leavePart } = params ?? {}
    if (
      typeof employeeId !== 'string' ||
      !employeeId.trim() ||
      employeeId.length > 80 ||
      ![startDate, endDate].every((v) => typeof v === 'string' && /^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(v))
    )
      throw new TypeError('请填写员工内部编号、起止日期')
    const query = new URLSearchParams({ employeeId, startDate, endDate })
    if (leavePart !== undefined) {
      if (!['full','first','last'].includes(leavePart) || (leavePart !== 'full' && startDate !== endDate))
        throw new TypeError('半班假仅支持同一开班日的 first 或 last')
      query.set('leavePart', leavePart)
    }
    return (await this.#send('leaveCalendar?' + query)).json.data
  }
  async leavePolicy() {
    return (await this.#send('leavePolicy')).json.data
  }
  async attendanceFormats() {
    return (await this.#send('attendanceFormats')).json.data
  }
  async changes(resource, params = {}) {
    if (!syncResources.includes(resource)) throw new TypeError('不支持此资源同步')
    const { cursor, ...options } = params
    if (!Object.keys(options).every((k) => ['month', 'pageSize'].includes(k)))
      throw new TypeError('同步参数无效')
    const query = queryFor(resource, options)
    query.delete('page')
    query.set('resource', resource)
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || !/^[a-f0-9-]{36}$/.test(cursor))
        throw new TypeError('请检查同步游标')
      query.set('cursor', cursor)
    }
    const { json, status } = await this.#send('changes?' + query)
    if (
      typeof json.hasMore !== 'boolean' ||
      !Array.isArray(json.data) ||
      typeof json.nextCursor !== 'string' ||
      !json.nextCursor ||
      json.nextCursor === cursor
    )
      throw new QingheError(status, '增量响应无效')
    return json
  }
  async *changePages(resource, params = {}) {
    const options = { ...params }
    for (;;) {
      const page = await this.changes(resource, options)
      yield page
      if (!page.hasMore) return
      options.cursor = page.nextCursor
    }
  }
  async withdraw(row, key) {
    return this.#write('requests/withdraw', row, key)
  }
  async cancelLeave(row, key) {
    return this.#write('requests/cancelLeave', row, key)
  }
  async createRequest(row, key) {
    return this.#write('requests', row, key)
  }
  async #write(path, row, idempotencyKey) {
    if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9._-]{8,100}$/.test(idempotencyKey)) {
      throw new TypeError('幂等键须为 8 至 100 个英文字母、数字、点、下划线或短横线')
    }
    if (path !== 'requests') {
      if (
        !row?.id ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1 ||
        (path.endsWith('cancelLeave') && !row.reason?.trim())
      )
        throw new TypeError('请检查申请编号、版本和操作原因')
    } else if (typeof row?.employeeId !== 'string' || !row.employeeId.trim())
      throw new TypeError('请填写 employeeId')
    const { json, status } = await this.#send(path, row, idempotencyKey)
    return { data: json.data, replayed: status === 200 }
  }
}
