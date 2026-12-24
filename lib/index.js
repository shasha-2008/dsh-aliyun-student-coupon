// local-aliyun-coupon —— dsh-go 原生插件宿主半侧。
//
// 只调用阿里云 BSS OpenAPI 的只读接口查询卡券：
//   1) DescribeCoupon（2023-09-30，ACS3-HMAC-SHA256 签名，费用中心「卡券」同源数据）
//   2) QueryCashCoupons（2017-12-14，RPC HMAC-SHA1 签名，旧接口，作回退）
// 凭据从环境变量或 ~/.dsh/aliyun-coupon.json 读取，只在本机引擎里用于签名，
// 下发给 App 视图的只有汇总数字与掩码后的 AccessKey ID。

import { createHash, createHmac, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-aliyun-student-coupon'

const ENDPOINT = 'business.aliyuncs.com'
const ENDPOINT_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.aliyuncs\.com$/
const CONFIG_PATH = join(homedir(), '.dsh', 'aliyun-coupon.json')
const CACHE_PATH = join(homedir(), '.dsh', 'aliyun-coupon-cache.json')

const REQUEST_TIMEOUT_MS = 15_000
const DATA_TTL_MS = 10 * 60 * 1000
const MIN_ATTEMPT_GAP_MS = 60 * 1000
const MAX_RESPONSE_CHARS = 512 * 1024
const DAY_MS = 24 * 60 * 60 * 1000

const CONSOLE_URL = 'https://usercenter2.aliyun.com/coupons'

const ENV_KEYS = {
  akId: ['ALIBABA_CLOUD_ACCESS_KEY_ID', 'ALIYUN_ACCESS_KEY_ID', 'ALIYUN_AK_ID'],
  akSecret: ['ALIBABA_CLOUD_ACCESS_KEY_SECRET', 'ALIYUN_ACCESS_KEY_SECRET', 'ALIYUN_AK_SECRET'],
  stsToken: ['ALIBABA_CLOUD_SECURITY_TOKEN', 'ALIYUN_STS_TOKEN'],
  endpoint: ['ALIYUN_BSS_ENDPOINT'],
}

const FILE_KEYS = {
  akId: ['akId', 'accessKeyId', 'AccessKeyId', 'aliyunAkId'],
  akSecret: ['akSecret', 'accessKeySecret', 'AccessKeySecret', 'aliyunAkSecret'],
  stsToken: ['stsToken', 'securityToken', 'SecurityToken', 'aliyunStsToken'],
  endpoint: ['endpoint', 'bssEndpoint'],
}

// ---------------------------------------------------------------- 内存状态

const store = {
  snapshot: null, // { configured, at, lastAttempt, coupons, source, akMask, error, configError }
  loading: null,
  listeners: new Set(),
  strips: new Set(),
}

// 启动时先用上次的缓存把数字显示出来，避免白屏；凭据仍会在刷新时重新校验。
try {
  const cached = JSON.parse(readFileSync(CACHE_PATH, 'utf8').replace(/^\uFEFF/, ''))
  if (cached && typeof cached === 'object' && Array.isArray(cached.coupons)) {
    store.snapshot = {
      configured: true,
      at: Number(cached.at) || 0,
      lastAttempt: Number(cached.lastAttempt) || 0,
      coupons: cached.coupons,
      source: 'cache',
      akMask: '',
      error: null,
      configError: null,
      account: typeof cached.account === 'string' ? cached.account : '',
      accounts: Array.isArray(cached.accounts) ? cached.accounts : [],
    }
  }
} catch {
  // 没有缓存或缓存损坏都无所谓，第一次查询会补上。
}

// ---------------------------------------------------------------- 小工具

function isEn(locale) {
  return String(locale ?? '').toLowerCase().startsWith('en')
}

function L(locale, zh, en) {
  return isEn(locale) ? en : zh
}

function clip(text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** RFC 3986 百分号编码：encodeURIComponent 另外漏掉 !'()*。 */
function percentEncode(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function canonicalQuery(params) {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${percentEncode(key)}=${percentEncode(value)}`)
    .join('&')
}

function isoTime(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function asMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value ?? '').trim()
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null
  const amount = Number(text)
  return Number.isFinite(amount) ? amount : null
}

function fmtAmount(value) {
  const amount = Number(value)
  return (Number.isFinite(amount) ? Math.max(0, amount) : 0).toFixed(2)
}

function maskAkId(akId) {
  const text = String(akId ?? '')
  if (!text) return ''
  if (text.length <= 8) return `${text.slice(0, 2)}***`
  return `${text.slice(0, 6)}…${text.slice(-4)}`
}

function safeEndpoint(candidate) {
  const text = String(candidate ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
  return ENDPOINT_RE.test(text) ? text : ENDPOINT
}

let dateFormatter = null
let timeFormatter = null
try {
  dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  timeFormatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
} catch {
  // 没有 Intl 时退回下面手写的 ISO 切片。
}

function fmtDate(ms) {
  if (!Number.isFinite(ms)) return '—'
  try {
    if (dateFormatter) return dateFormatter.format(new Date(ms))
  } catch {
    // ignore
  }
  return new Date(ms).toISOString().slice(0, 10)
}

function fmtDateTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  try {
    if (timeFormatter) return timeFormatter.format(new Date(ms))
  } catch {
    // ignore
  }
  return new Date(ms).toISOString().slice(5, 16).replace('T', ' ')
}

// ---------------------------------------------------------------- 凭据

function firstString(source, keys) {
  for (const key of keys) {
    const value = source?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/**
 * 解析用户从剪贴板粘来的 AccessKey：支持整段 JSON（含 akId / akSecret / 可选 stsToken），
 * 也支持两行纯文本（第一行 akId，第二行 akSecret），或 key=value 形式。
 */
function parseClipboardCredentials(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null

  let akId = ''
  let akSecret = ''
  let stsToken = ''

  if (raw.startsWith('{')) {
    let parsed = null
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch {
      parsed = null
    }
    if (parsed) {
      akId = firstString(parsed, ['akId', 'accessKeyId', 'AccessKeyId', 'ALIBABA_CLOUD_ACCESS_KEY_ID'])
      akSecret = firstString(parsed, ['akSecret', 'accessKeySecret', 'AccessKeySecret', 'ALIBABA_CLOUD_ACCESS_KEY_SECRET'])
      stsToken = firstString(parsed, ['stsToken', 'securityToken', 'SecurityToken', 'ALIBABA_CLOUD_SECURITY_TOKEN'])
    }
  }

  // 带标签的文本，例如 RAM 控制台复制的：
  //   AccessKey ID: LTAI…
  //   AccessKey Secret: …
  if (!akId) {
    const match = raw.match(/(?:access\s*key\s*id|accesskeyid|akid|ak_id)\s*[:：=\s]*\s*([A-Za-z0-9._-]{8,64})/i)
    if (match) akId = match[1]
  }
  if (!akSecret) {
    const match = raw.match(/(?:access\s*key\s*secret|accesskeysecret|aksecret|ak_secret)\s*[:：=\s]*\s*([A-Za-z0-9/+._=-]{8,128})/i)
    if (match) akSecret = match[1]
  }

  // 任意位置找 LTAI 开头的 ID
  if (!akId) {
    const match = raw.match(/\b(LTAI[A-Za-z0-9._-]{8,56})\b/)
    if (match) akId = match[1]
  }

  // 剩下的 token 里找 Secret（两行纯文本、空格分隔都能认）
  if (!akSecret) {
    const tokens = raw.match(/[A-Za-z0-9/+._=-]{8,128}/g) || []
    const skip = /^(accesskey|accesskeyid|accesskeysecret|akid|aksecret|secret|secretkey|id)$/i
    const candidates = tokens.filter(token => token !== akId && !skip.test(token))
    akSecret = candidates.find(token => /\d/.test(token) && /[A-Za-z]/.test(token)) || candidates[0] || ''
  }

  if (!stsToken) {
    const match = raw.match(/stsToken\s*[:=]\s*([^\s,;"']+)/i)
    if (match) stsToken = match[1]
  }

  akId = akId.trim()
  akSecret = akSecret.trim()
  stsToken = stsToken.trim()
  if (!akId || !akSecret) return null
  if (!/^[A-Za-z0-9._-]{8,64}$/.test(akId)) return null
  if (akSecret.length < 8 || akSecret.length > 128 || /\s/.test(akSecret)) return null
  return { akId, akSecret, stsToken }
}

/** 写入 ~/.dsh/aliyun-coupon.json（0600），保留文件里原有的其它字段。 */
const DEFAULT_ACCOUNT_NAME = '账号 1'

/** 把配置文件里的账号整理成一个列表；没有 accounts 字段时兼容旧的单账号配置。 */
function normalizeAccounts(settings) {
  const list = []
  if (settings && Array.isArray(settings.accounts)) {
    for (const item of settings.accounts) {
      if (!item || typeof item !== 'object') continue
      const akId = firstString(item, FILE_KEYS.akId)
      const akSecret = firstString(item, FILE_KEYS.akSecret)
      const stsToken = firstString(item, FILE_KEYS.stsToken)
      if (!akId || !akSecret) continue
      let name = String(item.name ?? '').trim() || `账号 ${list.length + 1}`
      let unique = name
      let n = 2
      while (list.some(existing => existing.name === unique)) {
        unique = `${name} ${n}`
        n += 1
      }
      list.push({ name: unique, akId, akSecret, stsToken })
    }
  }
  if (list.length === 0 && settings) {
    const akId = firstString(settings, FILE_KEYS.akId)
    const akSecret = firstString(settings, FILE_KEYS.akSecret)
    const stsToken = firstString(settings, FILE_KEYS.stsToken)
    if (akId && akSecret) list.push({ name: DEFAULT_ACCOUNT_NAME, akId, akSecret, stsToken })
  }
  return list
}

/** 保存一组 AccessKey：已存在同 akId 的账号就更新，否则新增一个账号并切换过去。 */
async function saveConfig(credentials) {
  let existing = {}
  try {
    const raw = await readFile(CONFIG_PATH, 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed
  } catch {
    // 没有旧配置或旧配置损坏，直接覆盖。
  }
  const accounts = normalizeAccounts(existing)
  let account = accounts.find(item => item.akId === credentials.akId)
  if (account) {
    account.akSecret = credentials.akSecret
    if (credentials.stsToken) account.stsToken = credentials.stsToken
    else delete account.stsToken
  } else {
    let index = accounts.length + 1
    let name = `账号 ${index}`
    while (accounts.some(item => item.name === name)) {
      index += 1
      name = `账号 ${index}`
    }
    account = { name, akId: credentials.akId, akSecret: credentials.akSecret }
    if (credentials.stsToken) account.stsToken = credentials.stsToken
    accounts.push(account)
  }
  const next = {
    ...existing,
    accounts,
    active: account.name,
    akId: account.akId,
    akSecret: account.akSecret,
  }
  if (account.stsToken) next.stsToken = account.stsToken
  else delete next.stsToken
  await mkdir(join(homedir(), '.dsh'), { recursive: true })
  await writeFile(CONFIG_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  try {
    await chmod(CONFIG_PATH, 0o600)
  } catch {
    // 有些文件系统不支持 chmod，忽略。
  }
  return account.name
}

/** 切换当前显示哪个账号；返回账号名，找不到返回 null。 */
async function setActiveAccount(name) {
  const target = String(name ?? '').trim()
  if (!target) return null
  let existing = {}
  try {
    const raw = await readFile(CONFIG_PATH, 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed
  } catch {
    return null
  }
  const accounts = normalizeAccounts(existing)
  const account = accounts.find(item => item.name === target)
  if (!account) return null
  const next = {
    ...existing,
    accounts,
    active: account.name,
    akId: account.akId,
    akSecret: account.akSecret,
  }
  if (account.stsToken) next.stsToken = account.stsToken
  else delete next.stsToken
  await mkdir(join(homedir(), '.dsh'), { recursive: true })
  await writeFile(CONFIG_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  try {
    await chmod(CONFIG_PATH, 0o600)
  } catch {
    // 忽略
  }
  return account.name
}

async function resolveCredentials() {
  let fileSettings = null
  let configError = null
  try {
    const raw = await readFile(CONFIG_PATH, 'utf8')
    fileSettings = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      if (error instanceof SyntaxError) {
        configError = {
          zh: '配置文件不是合法 JSON：~/.dsh/aliyun-coupon.json',
          en: 'Config file is not valid JSON: ~/.dsh/aliyun-coupon.json',
        }
      } else {
        configError = {
          zh: `配置文件读不了（${error?.code ?? '错误'}）：~/.dsh/aliyun-coupon.json`,
          en: `Cannot read config file (${error?.code ?? 'error'}): ~/.dsh/aliyun-coupon.json`,
        }
      }
    }
  }

  const envSource = {}
  for (const [field, names] of Object.entries(ENV_KEYS)) {
    for (const key of names) {
      if (process.env[key]) {
        envSource[field] = process.env[key]
        break
      }
    }
  }

  const accounts = normalizeAccounts(fileSettings)
  const requested = String(fileSettings?.active ?? '').trim()
  const active = accounts.find(item => item.name === requested) || accounts[0] || null
  const envId = firstString(envSource, ['akId'])
  const envSecret = firstString(envSource, ['akSecret'])

  let akId = ''
  let akSecret = ''
  let stsToken = ''
  let account = ''
  if (envId && envSecret) {
    akId = envId
    akSecret = envSecret
    stsToken = firstString(envSource, ['stsToken'])
    account = '环境变量'
  } else if (active) {
    akId = active.akId
    akSecret = active.akSecret
    stsToken = active.stsToken
    account = active.name
  }
  const endpoint = safeEndpoint(firstString(envSource, ['endpoint']) || firstString(fileSettings, FILE_KEYS.endpoint))

  return {
    akId,
    akSecret,
    stsToken,
    endpoint,
    configured: Boolean(akId && akSecret),
    configError,
    account,
    accounts: accounts.map(item => item.name),
  }
}

// ---------------------------------------------------------------- 阿里云请求

class CouponError extends Error {
  constructor(zh, en, code = 'error') {
    super(zh)
    this.name = 'CouponError'
    this.zh = zh
    this.en = en
    this.code = code
  }
}

function errorForCode(rawCode) {
  const code = String(rawCode ?? '').slice(0, 40).replace(/[^A-Za-z0-9.]/g, '')
  if (/InvalidAccessKeyId/i.test(code)) {
    return new CouponError('AccessKey ID 不存在，检查配置文件里的 akId', 'AccessKey ID not found — check akId in the config file', code)
  }
  if (/SignatureDoesNotMatch/i.test(code)) {
    return new CouponError('AccessKey Secret 不正确', 'AccessKey Secret is incorrect', code)
  }
  if (/NotAuthorized|Forbidden|NoPermission|NoAccess/i.test(code)) {
    return new CouponError(
      '这个 AccessKey 没有读取优惠券的权限（需要 bss:DescribeCoupon 只读权限）',
      'This AccessKey cannot read coupons (needs the read-only bss:DescribeCoupon permission)',
      code,
    )
  }
  if (/Throttl/i.test(code)) {
    return new CouponError('请求太频繁，稍后再试', 'Requests are too frequent — try again later', code)
  }
  if (/NotApplicable/i.test(code)) {
    return new CouponError('当前账号类型不支持查询优惠券', 'This account type cannot query coupons', code)
  }
  return new CouponError(`阿里云返回错误：${code || '未知错误'}`, `Alibaba Cloud returned ${code || 'an error'}`, code || 'api')
}

function throwIfApiError(data, status) {
  const code = String(data?.Code ?? '')
  if (code && !/^success$/i.test(code)) throw errorForCode(code)
  if (data?.Success === false) throw errorForCode(data?.Code ?? 'Failed')
  if (status === 401 || status === 403) throw errorForCode('Forbidden')
}

async function readJson(response) {
  const text = await response.text()
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new CouponError('阿里云返回内容过大', 'Response from Alibaba Cloud is too large', 'payload')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new CouponError('阿里云返回的不是 JSON', 'Alibaba Cloud returned non-JSON', 'payload')
  }
}

/** DescribeCoupon：POST + 查询串，ACS3-HMAC-SHA256 签名。 */
export function buildDescribeRequest(credentials, options = {}) {
  const { page = 1, pageSize = 50, now = new Date(), nonce = randomUUID() } = options
  const endpoint = safeEndpoint(credentials?.endpoint ?? options.endpoint)
  const query = canonicalQuery({ CurrentPage: page, PageSize: pageSize })
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    host: endpoint,
    'x-acs-action': 'DescribeCoupon',
    'x-acs-content-sha256': sha256Hex(''),
    'x-acs-date': isoTime(now),
    'x-acs-signature-nonce': nonce,
    'x-acs-version': '2023-09-30',
  }
  if (credentials?.stsToken) headers['x-acs-security-token'] = credentials.stsToken
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map(key => `${key}:${headers[key].trim()}\n`).join('')
  const signedHeaders = names.join(';')
  const canonicalRequest = ['POST', '/', query, canonicalHeaders, signedHeaders, sha256Hex('')].join('\n')
  const signature = createHmac('sha256', credentials?.akSecret ?? '')
    .update(`ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`)
    .digest('hex')
  headers.authorization = `ACS3-HMAC-SHA256 Credential=${credentials?.akId ?? ''},SignedHeaders=${signedHeaders},Signature=${signature}`
  headers.accept = 'application/json'
  return {
    url: `https://${endpoint}/?${query}`,
    init: { method: 'POST', headers, body: '', redirect: 'error' },
  }
}

/** QueryCashCoupons：RPC 风格 HMAC-SHA1（SignatureVersion 1.0）。 */
export function buildCashCouponsRequest(credentials, options = {}) {
  const { now = new Date(), nonce = randomUUID() } = options
  const endpoint = safeEndpoint(credentials?.endpoint ?? options.endpoint)
  const params = {
    AccessKeyId: credentials?.akId ?? '',
    Action: 'QueryCashCoupons',
    EffectiveOrNot: 'true',
    Format: 'JSON',
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: nonce,
    SignatureVersion: '1.0',
    Timestamp: isoTime(now),
    Version: '2017-12-14',
  }
  if (credentials?.stsToken) params.SecurityToken = credentials.stsToken
  const query = canonicalQuery(params)
  const stringToSign = `POST&${percentEncode('/')}&${percentEncode(query)}`
  const signature = createHmac('sha1', `${credentials?.akSecret ?? ''}&`).update(stringToSign).digest('base64')
  return {
    url: `https://${endpoint}/`,
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: `${query}&Signature=${percentEncode(signature)}`,
      redirect: 'error',
    },
  }
}

// ---------------------------------------------------------------- 响应解析

export function parseDescribeCoupon(item) {
  const raw = item ?? {}
  return {
    no: String(raw.CouponNo ?? raw.CouponId ?? ''),
    typeName: String(raw.CouponTypeName ?? raw.CouponType ?? ''),
    status: String(raw.Status ?? ''),
    currency: String(raw.Currency ?? 'CNY'),
    nominal: asMoney(raw.Amount),
    remaining: asMoney(raw.RemainAmount),
    start: String(raw.StartTime ?? ''),
    expiry: String(raw.EndTime ?? ''),
    products: Array.isArray(raw.ItemNames) ? raw.ItemNames.join('、') : String(raw.ItemNames ?? ''),
    remark: String(raw.Remark ?? ''),
  }
}

export function parseCashCoupon(item) {
  const raw = item ?? {}
  return {
    no: String(raw.CashCouponNo ?? raw.CashCouponId ?? ''),
    typeName: '代金券',
    status: String(raw.Status ?? ''),
    currency: 'CNY',
    nominal: asMoney(raw.NominalValue),
    remaining: asMoney(raw.Balance),
    start: String(raw.EffectiveTime ?? ''),
    expiry: String(raw.ExpiryTime ?? ''),
    products: String(raw.ApplicableProducts ?? ''),
    remark: String(raw.Description ?? ''),
  }
}

async function fetchDescribePage(credentials, page, signal) {
  const { url, init } = buildDescribeRequest(credentials, { page, pageSize: 50 })
  const response = await fetch(url, { ...init, signal })
  const data = await readJson(response)
  throwIfApiError(data, response.status)
  return data
}

async function fetchCashCoupons(credentials, signal) {
  const { url, init } = buildCashCouponsRequest(credentials)
  const response = await fetch(url, { ...init, signal })
  const data = await readJson(response)
  throwIfApiError(data, response.status)
  const raw = data?.Data?.CashCoupon ?? data?.CashCoupon
  return Array.isArray(raw) ? raw.map(parseCashCoupon) : []
}

async function queryCoupons(credentials, signal) {
  let describeOk = false
  let describeError = null
  let coupons = []

  try {
    for (let page = 1; page <= 5; page += 1) {
      const data = await fetchDescribePage(credentials, page, signal)
      const list = Array.isArray(data?.Data) ? data.Data : []
      coupons = coupons.concat(list.map(parseDescribeCoupon))
      const total = Number(data?.TotalCount)
      if (list.length === 0) break
      if (Number.isFinite(total) && coupons.length >= total) break
      if (list.length < 50) break
    }
    describeOk = true
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error
    describeError = error
  }

  if (coupons.length === 0) {
    try {
      const cash = await fetchCashCoupons(credentials, signal)
      if (cash.length > 0) return { coupons: cash, source: 'QueryCashCoupons' }
      if (describeOk) return { coupons: [], source: 'DescribeCoupon' }
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error
      if (!describeOk && !describeError) describeError = error
    }
  }

  if (!describeOk && coupons.length === 0 && describeError) throw describeError
  return { coupons, source: describeOk ? 'DescribeCoupon' : 'QueryCashCoupons' }
}

// ---------------------------------------------------------------- 汇总

function buildCoupons(rawCoupons) {
  const now = Date.now()
  return (rawCoupons ?? []).map(item => {
    const nominal = asMoney(item?.nominal)
    const remaining = asMoney(item?.remaining)
    const expiryMs = Date.parse(item?.expiry ?? '')
    const validExpiry = Number.isFinite(expiryMs)
    const statusOk = /available/i.test(String(item?.status ?? ''))
    const expired = validExpiry && expiryMs <= now
    const usable = statusOk && !expired && (remaining ?? 0) > 0
    return {
      no: String(item?.no ?? ''),
      typeName: String(item?.typeName ?? ''),
      status: String(item?.status ?? ''),
      currency: String(item?.currency ?? 'CNY'),
      nominal,
      remaining,
      start: String(item?.start ?? ''),
      expiry: String(item?.expiry ?? ''),
      products: String(item?.products ?? ''),
      remark: String(item?.remark ?? ''),
      expiryMs,
      expired,
      usable,
      daysLeft: validExpiry ? Math.ceil((expiryMs - now) / DAY_MS) : null,
    }
  })
}

const STUDENT_WORDS = /学生|高校|校园|云工开物|student|campus|edu/i

export function pickStudentCoupon(coupons) {
  const byAmount = coupons.filter(item => Math.abs((item.nominal ?? 0) - 300) < 0.01)
  const byName = coupons.filter(item => STUDENT_WORDS.test(`${item.remark} ${item.typeName} ${item.products}`))
  const pool = byAmount.length > 0 ? byAmount : byName
  if (pool.length === 0) return null
  return (
    [...pool].sort(
      (a, b) =>
        Number(b.usable) - Number(a.usable) ||
        (b.remaining ?? 0) - (a.remaining ?? 0) ||
        (a.expiryMs || Infinity) - (b.expiryMs || Infinity),
    )[0] ?? null
  )
}

export function summarizeCoupons(rawCoupons) {
  const coupons = buildCoupons(rawCoupons)
  const available = coupons.filter(item => item.usable)
  const student = pickStudentCoupon(coupons)
  const focus = student ? [student] : available.length > 0 ? available : coupons
  const nominal = focus.reduce((sum, item) => sum + (item.nominal ?? 0), 0)
  const remaining = focus.reduce((sum, item) => sum + (item.remaining ?? 0), 0)
  const used = Math.max(0, nominal - remaining)
  const expiries = focus.map(item => item.expiryMs).filter(Number.isFinite)
  const expiryMs = expiries.length > 0 ? Math.min(...expiries) : NaN
  const daysLeft = Number.isFinite(expiryMs) ? Math.ceil((expiryMs - Date.now()) / DAY_MS) : null
  return {
    coupons,
    student,
    focus,
    focusCount: focus.length,
    nominal,
    remaining,
    used,
    percent: nominal > 0 ? Math.round((used / nominal) * 1000) / 10 : 0,
    expiryMs,
    daysLeft,
    allExpired: focus.length > 0 && focus.every(item => !item.usable),
  }
}

function toneForCoupon(item) {
  if (!item.usable) return item.expired || (item.remaining ?? 0) <= 0 ? 'bad' : 'muted'
  if (item.daysLeft != null && item.daysLeft <= 30) return 'warn'
  return 'good'
}

// ---------------------------------------------------------------- 快照与刷新

function toUserError(error) {
  if (error instanceof CouponError) return { zh: error.zh, en: error.en }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return { zh: '阿里云接口超时，稍后再试', en: 'Alibaba Cloud timed out — try again later' }
  }
  return { zh: '连不上阿里云，检查网络后重试', en: 'Cannot reach Alibaba Cloud — check the network' }
}

async function persistCache(snapshot) {
  try {
    await mkdir(join(homedir(), '.dsh'), { recursive: true })
    const payload = JSON.stringify({
      version: 1,
      at: snapshot.at,
      lastAttempt: snapshot.lastAttempt,
      source: snapshot.source,
      coupons: snapshot.coupons,
      account: snapshot.account || '',
      accounts: snapshot.accounts || [],
    })
    await writeFile(CACHE_PATH, payload, 'utf8')
  } catch {
    // 缓存写不了不影响主流程。
  }
}

function publish() {
  for (const listener of store.listeners) {
    try {
      listener()
    } catch {
      // 单个订阅者出错不影响其它订阅者。
    }
  }
  for (const entry of store.strips) {
    try {
      entry.emit({ text: stripText(entry.locale), icon: 'wallet' })
    } catch {
      // 订阅可能已经断开。
    }
  }
}

async function doRefresh(signal) {
  const credentials = await resolveCredentials()
  const attemptAt = Date.now()

  if (!credentials.configured) {
    return {
      configured: false,
      at: 0,
      lastAttempt: attemptAt,
      coupons: [],
      source: '',
      akMask: '',
      error: null,
      configError: credentials.configError,
      account: credentials.account || '',
      accounts: credentials.accounts || [],
    }
  }

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const effectiveSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

  try {
    const result = await queryCoupons(credentials, effectiveSignal)
    return {
      configured: true,
      at: Date.now(),
      lastAttempt: attemptAt,
      coupons: result.coupons,
      source: result.source,
      akMask: maskAkId(credentials.akId),
      error: null,
      configError: credentials.configError,
      account: credentials.account || '',
      accounts: credentials.accounts || [],
    }
  } catch (error) {
    const userError = toUserError(error)
    const previous = store.snapshot
    if (previous?.configured && Array.isArray(previous.coupons) && previous.coupons.length > 0) {
      return {
        ...previous,
        lastAttempt: attemptAt,
        akMask: maskAkId(credentials.akId) || previous.akMask,
        error: userError,
        configError: credentials.configError,
        account: credentials.account || '',
        accounts: credentials.accounts || [],
      }
    }
    return {
      configured: true,
      at: 0,
      lastAttempt: attemptAt,
      coupons: [],
      source: '',
      akMask: maskAkId(credentials.akId),
      error: userError,
      configError: credentials.configError,
      account: credentials.account || '',
      accounts: credentials.accounts || [],
    }
  }
}

export async function ensureSnapshot(options = {}) {
  const { force = false, maxAge = DATA_TTL_MS, signal } = options
  const current = store.snapshot
  const now = Date.now()

  if (!force && current) {
    if (!current.configured) {
      if (now - (current.lastAttempt || 0) < 2_000) return current
    } else if (!current.error && now - (current.at || 0) < maxAge) {
      return current
    } else if (now - (current.lastAttempt || 0) < MIN_ATTEMPT_GAP_MS) {
      return current
    }
  }

  if (store.loading) return store.loading

  store.loading = (async () => {
    const snapshot = await doRefresh(signal)
    store.snapshot = snapshot
    if (snapshot.configured && snapshot.coupons.length > 0 && !snapshot.error) {
      await persistCache(snapshot)
    }
    publish()
    return snapshot
  })()

  try {
    return await store.loading
  } finally {
    store.loading = null
  }
}

// ---------------------------------------------------------------- 文案与数据

export function stripText(locale) {
  const snapshot = store.snapshot
  if (!snapshot) return clip(L(locale, '阿里云券 读取中', 'Coupon loading'), 24)
  if (!snapshot.configured) return clip(L(locale, '阿里云券 未配置', 'Coupon not set'), 24)
  if (snapshot.error && (snapshot.coupons || []).length === 0) {
    return clip(L(locale, '阿里云券 读取失败', 'Coupon error'), 24)
  }
  if ((snapshot.coupons || []).length === 0) return clip(L(locale, '阿里云券 暂无券', 'No coupons'), 24)

  const summary = summarizeCoupons(snapshot.coupons)
  const target = summary.student ?? summary.focus[0] ?? null
  if (!target) return clip(L(locale, '阿里云券 暂无券', 'No coupons'), 24)

  const remaining = fmtAmount(summary.student ? target.remaining : summary.remaining)
  let tail = ''
  if (target.expired) tail = L(locale, ' 已过期', ' expired')
  else if ((target.remaining ?? 0) <= 0) tail = L(locale, ' 已用完', ' used up')
  else if (target.daysLeft != null) tail = L(locale, ` 剩${target.daysLeft}天`, ` ${target.daysLeft}d`)

  if (summary.student) {
    return clip(`${L(locale, '学生券', 'Coupon')} ¥${remaining}${tail}`, 24)
  }
  return clip(`${L(locale, '可用券', 'Coupons')} ¥${remaining} · ${summary.focusCount}${L(locale, '张', '')}`, 24)
}

function setupPanelData(locale, snapshot) {
  const steps = [
    [
      L(locale, '方式一：复制配置到剪贴板', 'Way 1: copy the config to the clipboard'),
      L(locale, '{"akId":"LTAI…","akSecret":"…"}，再点上方「录入 AK」', '{"akId":"LTAI…","akSecret":"…"} then tap "Set key" above'),
    ],
    [
      L(locale, '方式二：写配置文件', 'Way 2: write the config file'),
      '~/.dsh/aliyun-coupon.json',
    ],
    [
      L(locale, '授权只读接口', 'Grant the read-only APIs'),
      'bss:DescribeCoupon、bss:DescribeCoupons',
    ],
    [
      L(locale, '没有 AccessKey？', 'No AccessKey yet?'),
      L(locale, 'RAM 控制台 → 用户 → 使用永久 AccessKey 访问', 'RAM console → Users → permanent AccessKey'),
    ],
  ]

  return {
    ...accountPanelFields(locale, snapshot),
    hero: {
      label: L(locale, '学生券余额', 'Student coupon'),
      value: L(locale, '未配置', 'Not set'),
      caption: L(locale, '填好 AccessKey 后点刷新', 'Add an AccessKey, then refresh'),
      tone: 'warn',
    },
    usedPercent: 0,
    progressLabel: L(locale, '已用额度', 'Used'),
    progressCaption: '—',
    facts: [
      [L(locale, '配置文件', 'Config file'), '~/.dsh/aliyun-coupon.json'],
      [L(locale, '文件内容', 'File content'), '{"akId":"LTAI…","akSecret":"…"}'],
      [L(locale, '所需权限', 'Permission'), 'bss:DescribeCoupon'],
    ],
    note: snapshot.configError
      ? snapshot.configError[isEn(locale) ? 'en' : 'zh']
      : L(
          locale,
          '在 RAM 控制台建一个只读用户；把 JSON 复制到剪贴板后点上方「录入 AK」即可自动保存。',
          'Create a read-only RAM user; copy the JSON to the clipboard and tap "Set key" above to save it.',
        ),
    noteTone: snapshot.configError ? 'bad' : 'info',
    rows: steps.map(([title, subtitle]) => ({ title, subtitle })),
    footer: L(locale, '凭据只在本机引擎里用于签名', 'Credentials are only used for signing on this host'),
  }
}

function errorPanelData(locale, snapshot) {
  const errorText = snapshot.error?.[isEn(locale) ? 'en' : 'zh'] ?? '—'
  const configText = snapshot.configError?.[isEn(locale) ? 'en' : 'zh'] ?? ''
  return {
    ...accountPanelFields(locale, snapshot),
    hero: {
      label: L(locale, '学生券余额', 'Student coupon'),
      value: '—',
      caption: L(locale, '查询失败', 'Query failed'),
      tone: 'bad',
    },
    usedPercent: 0,
    progressLabel: L(locale, '已用额度', 'Used'),
    progressCaption: '—',
    facts: [
      [L(locale, '错误', 'Error'), errorText],
      [L(locale, '配置文件', 'Config file'), '~/.dsh/aliyun-coupon.json'],
      [L(locale, '上次尝试', 'Last try'), fmtDateTime(snapshot.lastAttempt)],
    ],
    note: configText
      ? configText
      : L(
          locale,
          '检查 AccessKey、只读权限和网络后点刷新。',
          'Check the AccessKey, read-only permission and network, then refresh.',
        ),
    noteTone: 'bad',
    rows: [],
    footer: '',
  }
}

function accountPanelFields(locale, snapshot) {
  const accounts = Array.isArray(snapshot?.accounts) ? snapshot.accounts : []
  const active = String(snapshot?.account ?? '')
  return {
    accounts,
    activeAccount: active,
    accountOptions:
      accounts.length > 0
        ? accounts.map(name => ({ label: name, value: name }))
        : [{ label: L(locale, '未绑定', 'Not bound'), value: '' }],
    accountLabel: L(locale, '切换账号（点选即切换）', 'Switch account (tap to switch)'),
  }
}

export function panelData(locale) {
  const snapshot = store.snapshot
  if (!snapshot) {
    return {
      ...accountPanelFields(locale, null),
      hero: {
        label: L(locale, '学生券余额', 'Student coupon'),
        value: '…',
        caption: L(locale, '正在读取', 'Loading'),
        tone: 'muted',
      },
      usedPercent: 0,
      progressLabel: L(locale, '已用额度', 'Used'),
      progressCaption: '—',
      facts: [],
      note: L(locale, '正在读取阿里云卡券…', 'Loading coupons…'),
      noteTone: 'info',
      rows: [],
      footer: '',
    }
  }

  if (!snapshot.configured) return setupPanelData(locale, snapshot)
  if (snapshot.error && (snapshot.coupons || []).length === 0) return errorPanelData(locale, snapshot)

  const summary = summarizeCoupons(snapshot.coupons)
  const student = summary.student
  const target = student ?? summary.focus[0] ?? null

  let tone = 'muted'
  if (student) tone = toneForCoupon(student)
  else if (!summary.allExpired && summary.focusCount > 0) {
    tone = summary.daysLeft != null && summary.daysLeft <= 30 ? 'warn' : 'good'
  }

  const expiryText = Number.isFinite(summary.expiryMs)
    ? `${fmtDate(summary.expiryMs)}${
        summary.daysLeft != null
          ? summary.daysLeft >= 0
            ? L(locale, `（剩 ${summary.daysLeft} 天）`, ` (${summary.daysLeft} d left)`)
            : L(locale, '（已过期）', ' (expired)')
          : ''
      }`
    : '—'

  const facts = student
    ? [
        [L(locale, '面值', 'Face value'), `¥${fmtAmount(summary.nominal)}`],
        [L(locale, '已用', 'Used'), `¥${fmtAmount(summary.used)}`],
        [L(locale, '剩余', 'Remaining'), `¥${fmtAmount(summary.remaining)}`],
        [L(locale, '到期', 'Expiry'), expiryText],
        [
          L(locale, '下次可领', 'Next claim'),
          student.expiryMs < Date.now()
            ? L(locale, '现在可重新领取', 'Can claim again now')
            : L(locale, `${fmtDate(student.expiryMs)} 之后`, `after ${fmtDate(student.expiryMs)}`),
        ],
      ]
    : [
        [L(locale, '面值合计', 'Total face'), `¥${fmtAmount(summary.nominal)}`],
        [L(locale, '已用合计', 'Total used'), `¥${fmtAmount(summary.used)}`],
        [L(locale, '剩余合计', 'Total remaining'), `¥${fmtAmount(summary.remaining)}`],
        [L(locale, '最早到期', 'Earliest expiry'), expiryText],
        [L(locale, '券张数', 'Coupons'), String(summary.focusCount)],
      ]

  if (snapshot.account) facts.push([L(locale, '账号', 'Account'), snapshot.account])

  let noteText = ''
  let noteTone = 'info'
  if (student) {
    if ((student.remaining ?? 0) <= 0) {
      noteText = L(locale, '学生券额度已经用完。', 'The student coupon is fully used.')
      noteTone = 'info'
    } else if (student.expired) {
      noteText = L(locale, '学生券已过期，未用额度已作废。', 'The student coupon expired; the unused amount is void.')
      noteTone = 'bad'
    } else if (!student.usable) {
      noteText = L(locale, '学生券当前不可用。', 'The student coupon is not available.')
      noteTone = 'warn'
    } else if (student.daysLeft != null && student.daysLeft <= 30) {
      noteText = L(
        locale,
        `学生券快到期了：还剩 ${student.daysLeft} 天，余额 ¥${fmtAmount(student.remaining)}。`,
        `The student coupon expires soon: ${student.daysLeft} days left, ¥${fmtAmount(student.remaining)} remaining.`,
      )
      noteTone = 'warn'
    } else {
      noteText = L(locale, '学生券状态正常。', 'The student coupon is active.')
      noteTone = 'good'
    }
  } else if (summary.focusCount === 0) {
    noteText = L(locale, '这个账号下没查到优惠券。', 'No coupons were found for this account.')
    noteTone = 'info'
  } else if (summary.allExpired) {
    noteText = L(locale, '没有可用的券，下面列出已过期或用完的券。', 'No usable coupons; expired or used ones are listed below.')
    noteTone = 'info'
  } else {
    noteText = L(
      locale,
      '没找到 300 元学生券，下面显示当前可用券。',
      'No 300 CNY student coupon found; showing currently available coupons.',
    )
    noteTone = 'warn'
  }

  if (snapshot.error) {
    noteText += L(
      locale,
      ` 最近一次刷新失败（${snapshot.error.zh}），显示的是旧数据。`,
      ` Last refresh failed (${snapshot.error.en}); showing cached data.`,
    )
    noteTone = 'warn'
  }

  const sorted = [...summary.coupons].sort(
    (a, b) =>
      Number(b.usable) - Number(a.usable) ||
      (a.expiryMs || Infinity) - (b.expiryMs || Infinity),
  )
  const rows = sorted.slice(0, 20).map(item => {
    const used = Math.max(0, (item.nominal ?? 0) - (item.remaining ?? 0))
    const statusText = item.usable
      ? L(locale, '可用', 'Available')
      : item.expired
        ? L(locale, '已过期', 'Expired')
        : (item.remaining ?? 0) <= 0
          ? L(locale, '已用完', 'Used up')
          : L(locale, '不可用', 'Unavailable')
    return {
      title: `${item === student ? L(locale, '学生券 · ', 'Student · ') : ''}${item.typeName || L(locale, '优惠券', 'Coupon')} ¥${fmtAmount(item.nominal)}`,
      subtitle: `${L(locale, '余额', 'Balance')} ¥${fmtAmount(item.remaining)} · ${L(locale, '已用', 'Used')} ¥${fmtAmount(used)} · ${L(locale, '至', 'to')} ${fmtDate(item.expiryMs)} · ${statusText}`,
      trailing:
        item.usable && item.daysLeft != null
          ? L(locale, `${item.daysLeft} 天`, `${item.daysLeft} d`)
          : statusText,
      tone: item.usable ? (item.daysLeft != null && item.daysLeft <= 30 ? 'warn' : 'good') : 'muted',
      icon: item === student ? 'star' : 'coin',
    }
  })

  const sourceLabel =
    snapshot.source === 'cache'
      ? L(locale, '缓存', 'cache')
      : snapshot.source || 'DescribeCoupon'
  const footerPrefix = snapshot.error ? `${L(locale, '旧数据', 'cached')} · ` : ''

  return {
    hero: {
      label: student ? L(locale, '学生券余额', 'Student coupon') : L(locale, '可用券余额', 'Available balance'),
      value: `¥${fmtAmount(summary.remaining)}`,
      caption:
        summary.focusCount > 1
          ? L(locale, `共 ${summary.focusCount} 张 · 已用 ¥${fmtAmount(summary.used)}`, `${summary.focusCount} coupons · used ¥${fmtAmount(summary.used)}`)
          : L(locale, `面值 ¥${fmtAmount(summary.nominal)} · 已用 ¥${fmtAmount(summary.used)}`, `Face ¥${fmtAmount(summary.nominal)} · used ¥${fmtAmount(summary.used)}`),
      tone,
    },
    usedPercent: summary.percent,
    progressLabel: L(locale, `已用 ${summary.percent}%`, `Used ${summary.percent}%`),
    progressCaption: L(
      locale,
      `已用 ¥${fmtAmount(summary.used)} / 面值 ¥${fmtAmount(summary.nominal)}`,
      `Used ¥${fmtAmount(summary.used)} / face ¥${fmtAmount(summary.nominal)}`,
    ),
    ...accountPanelFields(locale, snapshot),
    facts,
    note: noteText,
    noteTone,
    rows,
    footer: `${footerPrefix}${L(locale, '更新于', 'Updated')} ${fmtDateTime(snapshot.at)} · ${snapshot.akMask || 'LTAI…'} · ${sourceLabel}`,
  }
}

// ---------------------------------------------------------------- 视图

function panelView(caps) {
  const locale = String(caps?.locale ?? 'zh')
  return {
    type: 'stack',
    title: L(locale, '阿里云学生券', 'Alibaba Cloud student coupon'),
    children: [
      {
        type: 'metric',
        label: { $: 'data.hero.label' },
        value: { $: 'data.hero.value' },
        caption: { $: 'data.hero.caption' },
        tone: { $: 'data.hero.tone' },
      },
      {
        type: 'progress',
        value: { $: 'data.usedPercent' },
        max: 100,
        label: { $: 'data.progressLabel' },
        caption: { $: 'data.progressCaption' },
        tone: { $: 'data.hero.tone' },
      },
      { type: 'keyValue', items: { $: 'data.facts' } },
      { type: 'callout', text: { $: 'data.note' }, tone: { $: 'data.noteTone' } },
      { type: 'text', text: { $: 'data.accountLabel' }, tone: 'muted' },
      {
        type: 'options',
        id: 'switch-account',
        options: { $: 'data.accountOptions' },
        selected: { $: 'data.activeAccount' },
      },
      { type: 'list', items: { $: 'data.rows' } },
      {
        type: 'actions',
        items: [
          { label: L(locale, '刷新', 'Refresh'), action: 'refresh', icon: 'refresh', style: 'primary' },
          { label: L(locale, '打开卡券页', 'Open coupons'), action: 'openConsole', icon: 'external' },
          { label: L(locale, '打开 RAM 用户', 'Open RAM users'), action: 'openRam', icon: 'user' },
        ],
      },
      { type: 'text', text: { $: 'data.footer' }, tone: 'muted' },
    ],
  }
}

// ---------------------------------------------------------------- 网页版（DSH Web UI）接入

const WEB_ROUTE_PREFIX = '/api/dsh-aliyun-student-coupon'

function maskCouponNumber(value) {
  const text = String(value ?? '')
  if (!text) return ''
  if (text.length <= 8) return `${text.slice(0, 2)}***`
  return `${text.slice(0, 4)}****${text.slice(-4)}`
}

function isLoopback(request) {
  const address = request.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function requestGuard(request, method) {
  if (!isLoopback(request)) return { status: 403, error: 'forbidden: loopback-only' }
  const headers = request.headers ?? {}
  if (headers['x-forwarded-for'] || headers['x-real-ip'] || headers.forwarded) {
    return { status: 403, error: 'forbidden: proxied request' }
  }
  if (String(headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') {
    return { status: 403, error: 'forbidden: cross-site request' }
  }
  if (method && request.method !== method) return { status: 405, error: 'method not allowed' }
  return null
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  })
  response.end(body)
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('too-large'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function normalizeWebSetup(input) {
  if (!input || typeof input !== 'object') return null
  const akId = String(input.akId ?? input.accessKeyId ?? input.AccessKeyId ?? '').trim()
  const akSecret = String(input.akSecret ?? input.accessKeySecret ?? input.AccessKeySecret ?? '').trim()
  const stsToken = String(input.stsToken ?? input.securityToken ?? input.SecurityToken ?? '').trim()
  if (!/^[A-Za-z0-9._-]{8,64}$/.test(akId)) return null
  if (akSecret.length < 8 || akSecret.length > 128 || /\s/.test(akSecret)) return null
  if (stsToken && (stsToken.length > 2048 || /\s/.test(stsToken))) return null
  return { akId, akSecret, stsToken }
}

function webPayload() {
  const snapshot = store.snapshot
  const summary = snapshot && Array.isArray(snapshot.coupons) ? summarizeCoupons(snapshot.coupons) : null
  const student = summary?.student ?? null
  let hint = ''
  if (!snapshot) hint = '正在读取…'
  else if (!snapshot.configured) {
    hint =
      snapshot.configError?.zh ||
      '未配置 AccessKey：把只读 RAM AccessKey 写进 ~/.dsh/aliyun-coupon.json'
  }
  return {
    ok: Boolean(summary) && !snapshot?.error,
    at: snapshot?.at ?? null,
    busy: Boolean(store.loading),
    configured: Boolean(snapshot?.configured),
    akMask: snapshot?.akMask || '',
    account: snapshot?.account || '',
    accounts: snapshot?.accounts || [],
    hint,
    error: snapshot?.error ? snapshot.error.zh : null,
    source: snapshot?.source || '',
    refreshMinutes: 10,
    focus: summary
      ? {
          hasStudent: Boolean(student),
          label: student ? '学生券' : '可用券',
          nominal: summary.nominal,
          remaining: summary.remaining,
          used: summary.used,
          percent: summary.percent,
          count: summary.focusCount,
          expiry: Number.isFinite(summary.expiryMs) ? new Date(summary.expiryMs).toISOString() : '',
          daysLeft: summary.daysLeft,
          allExpired: summary.allExpired,
        }
      : null,
    coupons: (summary?.coupons ?? []).slice(0, 20).map(item => ({
      no: maskCouponNumber(item.no),
      typeName: item.typeName,
      status: item.status,
      nominal: item.nominal,
      remaining: item.remaining,
      expiry: item.expiry,
      daysLeft: item.daysLeft,
      usable: item.usable,
      expired: item.expired,
      isStudent: student ? item.no === student.no && item.expiry === student.expiry : false,
    })),
  }
}

// ---------------------------------------------------------------- 接入

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // 输入框上方的状态条：显示剩余额度和到期天数，点一下打开面板。
    ctx.dshGo.strip('aliyun-coupon-strip', (scope, emit, caps) => {
      const locale = String(caps?.locale ?? 'zh')
      const entry = { emit, locale }
      store.strips.add(entry)

      const push = () => {
        try {
          emit({ text: stripText(locale), icon: 'wallet' })
        } catch {
          // 订阅已断开
        }
      }

      push()
      ensureSnapshot().then(push, push)

      const timer = setInterval(() => {
        ensureSnapshot().then(push, push)
      }, 60_000)
      timer.unref?.()

      return () => {
        clearInterval(timer)
        store.strips.delete(entry)
      }
    })

    // 胶囊：手动刷新，带 pending 等待效果。
    ctx.dshGo.on('aliyun-coupon-refresh', (scope, event) => {
      const locale = String(event?.locale ?? 'zh')
      return {
        pending: { label: L(locale, '正在查询阿里云', 'Checking Aliyun'), timeoutMs: 30_000 },
        result: async signal => {
          try {
            const snapshot = await ensureSnapshot({ force: true, signal })
            if (!snapshot.configured) {
              return { toast: L(locale, '还没配置 AccessKey', 'AccessKey not configured') }
            }
            if (snapshot.error && (snapshot.coupons || []).length === 0) {
              return { toast: clip(snapshot.error[isEn(locale) ? 'en' : 'zh'], 38) }
            }
            if (snapshot.error) {
              return { toast: L(locale, '刷新失败，显示旧数据', 'Refresh failed, showing cached') }
            }
            return { toast: stripText(locale) }
          } catch {
            return { toast: L(locale, '刷新失败，稍后再试', 'Refresh failed') }
          }
        },
      }
    })

    // 胶囊：从剪贴板粘贴 AccessKey（JSON 或两行文本），保存后立刻查询。
    ctx.dshGo.on('aliyun-coupon-setup', (scope, event) => {
      const locale = String(event?.locale ?? 'zh')
      const credentials = parseClipboardCredentials(scope.clipboard)
      if (!credentials) {
        return { toast: L(locale, '剪贴板里没有 AccessKey JSON', 'No AccessKey JSON in the clipboard') }
      }
      return {
        pending: { label: L(locale, '正在保存并查询', 'Saving and checking'), timeoutMs: 30_000 },
        result: async signal => {
          try {
            await saveConfig(credentials)
            const snapshot = await ensureSnapshot({ force: true, signal })
            if (!snapshot.configured) {
              return { toast: L(locale, '保存了，但没读到凭据', 'Saved, but no credentials found') }
            }
            if (snapshot.error) return { toast: clip(snapshot.error[isEn(locale) ? 'en' : 'zh'], 38) }
            return { toast: stripText(locale) }
          } catch {
            return { toast: L(locale, '保存失败，检查文件权限', 'Could not save the config') }
          }
        },
      }
    })

    // 面板：学生券余额、已用比例、逐张券明细。
    ctx.dshGo.panel('aliyun-coupon-panel', {
      view: (scope, caps) => panelView(caps),
      data: (scope, emit, caps) => {
        const locale = String(caps?.locale ?? 'zh')
        let closed = false
        const listener = () => {
          if (closed) return
          try {
            emit(panelData(locale))
          } catch {
            // 面板已关闭
          }
        }
        store.listeners.add(listener)
        listener()
        ensureSnapshot({ maxAge: 60_000 }).catch(() => {})
        return () => {
          closed = true
          store.listeners.delete(listener)
        }
      },
      actions: {
        refresh: (scope, event) => {
          const locale = String(event?.locale ?? 'zh')
          ensureSnapshot({ force: true }).catch(() => {})
          return { toast: L(locale, '正在刷新…', 'Refreshing…') }
        },
        openConsole: () => ({ link: CONSOLE_URL }),
        openRam: () => ({ link: 'https://ram.console.aliyun.com/users' }),
        'switch-account': (scope, event) => {
          const locale = String(event?.locale ?? 'zh')
          const name = String(event?.value?.value ?? '')
          if (!name) return { toast: L(locale, '还没有可切换的账号', 'No account to switch to') }
          setActiveAccount(name)
            .then(ok => {
              if (ok) ensureSnapshot({ force: true }).catch(() => {})
            })
            .catch(() => {})
          return { toast: L(locale, `已切换到 ${name}`, `Switched to ${name}`) }
        },
      },
    })
  })

  // 同一个插件在 DSH 网页版 / 桌面版里：给侧栏卡片提供只读数据（同一个 store、同一份配置）。
  ctx.inject(['webServer'], webCtx => {
    const overview = async (request, response) => {
      const rejection = requestGuard(request, 'GET')
      if (rejection) {
        sendJson(response, rejection.status, { ok: false, error: rejection.error })
        return
      }
      await ensureSnapshot({ maxAge: 600_000 }).catch(() => {})
      sendJson(response, 200, webPayload())
    }

    const manualRefresh = async (request, response) => {
      const rejection = requestGuard(request, 'POST')
      if (rejection) {
        sendJson(response, rejection.status, { ok: false, error: rejection.error })
        return
      }
      request.resume()
      await ensureSnapshot({ force: true }).catch(() => {})
      sendJson(response, 200, webPayload())
    }

    const setup = async (request, response) => {
      const rejection = requestGuard(request, 'POST')
      if (rejection) {
        sendJson(response, rejection.status, { ok: false, error: rejection.error })
        return
      }
      let raw
      try {
        raw = await readBody(request, 4096)
      } catch {
        sendJson(response, 400, { ok: false, error: '请求过大' })
        return
      }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        sendJson(response, 400, { ok: false, error: '内容不是合法 JSON' })
        return
      }
      const credentials = normalizeWebSetup(parsed)
      if (!credentials) {
        sendJson(response, 400, { ok: false, error: 'AccessKey 格式不正确' })
        return
      }
      try {
        await saveConfig(credentials)
      } catch {
        sendJson(response, 500, { ok: false, error: '保存失败，检查配置文件权限' })
        return
      }
      await ensureSnapshot({ force: true }).catch(() => {})
      sendJson(response, 200, webPayload())
    }

    const switchAccount = async (request, response) => {
      const rejection = requestGuard(request, 'POST')
      if (rejection) {
        sendJson(response, rejection.status, { ok: false, error: rejection.error })
        return
      }
      let raw
      try {
        raw = await readBody(request, 4096)
      } catch {
        sendJson(response, 400, { ok: false, error: '请求过大' })
        return
      }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        sendJson(response, 400, { ok: false, error: '内容不是合法 JSON' })
        return
      }
      const active = await setActiveAccount(String(parsed?.name ?? ''))
      if (!active) {
        sendJson(response, 400, { ok: false, error: '找不到这个账号' })
        return
      }
      await ensureSnapshot({ force: true }).catch(() => {})
      sendJson(response, 200, webPayload())
    }

    webCtx.effect(() =>
      webCtx.webServer.register({ kind: 'exact', path: `${WEB_ROUTE_PREFIX}/switch`, handler: switchAccount }),
    )

    webCtx.effect(() =>
      webCtx.webServer.register({ kind: 'exact', path: `${WEB_ROUTE_PREFIX}/overview`, handler: overview }),
    )
    webCtx.effect(() =>
      webCtx.webServer.register({ kind: 'exact', path: `${WEB_ROUTE_PREFIX}/refresh`, handler: manualRefresh }),
    )
    webCtx.effect(() =>
      webCtx.webServer.register({ kind: 'exact', path: `${WEB_ROUTE_PREFIX}/setup`, handler: setup }),
    )
  })
}

// 供离线自检使用的出口。
export const __test = {
  buildDescribeRequest,
  buildCashCouponsRequest,
  parseDescribeCoupon,
  parseCashCoupon,
  parseClipboardCredentials,
  summarizeCoupons,
  pickStudentCoupon,
  panelData,
  stripText,
  ensureSnapshot,
  store,
}
