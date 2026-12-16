import type { Detail, OrderImage, Token } from './types';
import type { SubmissionContent } from './customerSubmission.ts';
import { hasUnsafeMoneyNumber } from './money.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  readonly retryAfter?: string;
  readonly data?: unknown;
  constructor(status: number, code: string, retryAfter?: string, data?: unknown) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.data = data;
  }
}
export function rejectedBeforeWrite(error: unknown): boolean {
  return error instanceof ApiError && ['IMAGE_PROCESSING_BUSY', 'IMAGE_PROCESSING_TIMEOUT', 'IMAGE_PROCESSING_UNAVAILABLE', 'TEMP_STORAGE_UNAVAILABLE', 'PACKAGE_MAINTENANCE'].includes(error.code);
}
export function creationResultUnknown(error: unknown): boolean {
  if (rejectedBeforeWrite(error)) return false;
  return Boolean(error) && !(error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408);
}
export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return '网络连接失败，请检查连接后重试。';
  return ({
    READ_TIMEOUT: '读取超时，当前资料可能不是最新的，请重试',
    AUTH_TIMEOUT: '连接登录服务超时，请稍后重试。当前填写内容请先保留。',
    ORDER_CREATE_CLIENT_UPDATE_REQUIRED: '订单页面需要更新，请刷新后继续核对。',
    WRITE_TIMEOUT: '保存结果尚未确认，当前输入已保留，请核对结果后重试。',
    IMAGE_PROCESSING_BUSY: '图片正在处理中，请稍后重试。',
    IMAGE_PROCESSING_TIMEOUT: '图片处理超时，请换用较小图片后重试。',
    IMAGE_PROCESSING_UNAVAILABLE: '图片处理暂不可用，请稍后重试。',
    IMAGE_BATCH_TOO_LARGE: '每次最多上传 16 张图片，总文件不得超过 64 MiB；处理后的图片过大时请减少图片。',
    WORKBENCH_RESULT_TOO_LARGE: '当日订单内容较多，请刷新页面分批查看。',
    ORDER_ADDRESS_TOO_LONG: '地址最多填写 2000 个字符。',
    ORDER_ITEM_SPEC_TOO_LARGE: '当前商品规格过长，请精简后保存。',
    ORDER_SPEC_TOO_LARGE: '订单内商品规格总量过大，请精简后保存。',
    LOGIN_THROTTLED: '登录尝试次数过多，请稍后再试。',
    LOGIN_BUSY: '登录请求较多，请稍后重试。',
    AUTHENTICATION_FAILED: '工号或密码有误，或登录已过期。',
    SESSION_CHANGED: '当前标签页的登录会话已变更，请重新登录。',
    CURRENT_PASSWORD_INCORRECT: '当前密码不正确，新密码尚未保存。请填写初始化或重置时使用的旧密码后重试。',
    CONCURRENT_MODIFICATION: '资料已更新，输入已保留。核对后再保存。',
    IDEMPOTENCY_KEY_CONFLICT: '本次录单标识已有其他提交，请先核对原订单，再从详情中修改。',
    OTHER_ITEMS_INCOMPLETE: '还有商品未勾选完成，请先逐项核对（含主蛋糕）。',
    INVALID_PRODUCTION_TRANSITION: '制作状态已变化，请核对最新状态后操作。',
    INVALID_FULFILLMENT_TRANSITION: '当前订单不能执行此交付操作，请核对最新状态。',
    ORDER_NOT_CANCELLABLE: '此订单当前不能取消。',
    ORDER_NOT_FOUND: '订单或商品不存在。',
    ORDER_DELETED: '订单已删除，输入已保留。保留期内只可查询，不可修改或恢复。',
    ORDER_DELETED_FORBIDDEN: '当前岗位不能查看已删除订单。',
    DELETED_REPORT_UNAVAILABLE: '已删除订单不参与经营统计，请导出逐单 Excel ZIP。',
    PACKAGE_IMAGE_CHANGED: '套餐图已更换或删除，请核对商品参考图后再创建订单。',
    PACKAGE_NOT_FOUND: '套餐已删除或不存在，请重新选择。当前填写内容已保留。',
    PACKAGE_MAINTENANCE: '套餐正在维护，请稍后重试。',
    PACKAGE_FORBIDDEN: '仅店长可以管理套餐。',
    PACKAGE_NAME_CONFLICT: '套餐名称已存在，请使用可区分的名称。',
    PACKAGE_CREATION_CONFLICT: '原创建请求已保存且内容发生变化，请在套餐列表核对，勿重复创建。',
    IMAGE_NOT_FOUND: '图片已移除或不存在，请刷新图片列表核对。',
    IMAGE_TOO_LARGE: '单张图片不能超过 5 MiB。',
    UNSUPPORTED_IMAGE_FORMAT: '仅支持 JPG/PNG 图片，暂不支持 HEIC/WebP。',
    INVALID_IMAGE: '图片为空或已损坏，请重新选择。',
    IMAGE_DIMENSIONS_EXCEEDED: '图片尺寸过大，请选择较小的 JPG/PNG 图片。',
    IMAGE_ITEM_REQUIRED: '请选择图片对应的商品。',
    ITEM_ID_CONFLICT: '商品标识已被使用，请重新打开录单草稿。',
    IMAGE_UPLOAD_REMOVED: '该图片已被移除，请核对后重新选择图片。',
    ORDER_IMAGE_COUNT_EXCEEDED: '每个订单最多保留 40 张有效图片，请移除误传图片后重试。',
    ORDER_IMAGE_STORAGE_EXCEEDED: '订单图片存储上限为 32 MiB，已移除图片仍占用容量。',
    INVALID_UPLOAD_PARTS: '上传字段或文件格式无效，请重新选择图片。',
    UPLOAD_PART_TOO_LARGE: '上传信息过长，请缩减套餐内容或检查商品标识。',
    TEMP_STORAGE_UNAVAILABLE: '应用临时空间不足，请稍后重试。',
    UPLOAD_REQUEST_TOO_LARGE: '请求超过大小上限，请缩减提交内容后重试。',
    ORDER_ITEM_LIMIT_EXCEEDED: '每个订单最多记录 100 个商品项，包含已移除商品。',
    ORDER_IMAGE_LIMIT_EXCEEDED: '每个商品最多保留 5 张图片，请先移除误传图片。',
    EXPORT_IMAGE_CHANGED: '导出期间图片已变化，请重新导出。',
    EXPORT_BUSY: '导出任务正在运行，请稍后重试。',
    EXPORT_TIMEOUT: '导出超时，请缩小导出范围后重试。',
    IMAGE_DOWNLOAD_BUSY: '图片读取请求过多，请稍后重试。',
    EXPORT_EMPTY: '这些条件下没有订单，请调整日期或筛选条件。',
    EXPORT_LIMIT_EXCEEDED: '导出超过当前入口的日期限制或 100 张订单，请缩小范围或增加筛选条件。',
    EXPORT_FILE_TOO_LARGE: '导出文件过大，请缩小筛选范围；单张订单请联系管理员核对。',
    EXPORT_CONTENT_TOO_LARGE: '订单内容或记录过多，请缩小筛选范围；单张订单请联系管理员核对。',
    INVALID_EXPORT_RESPONSE: '未收到完整的导出文件，请核对下载记录后重试。',
    REPORT_LIMIT_EXCEEDED: '经营导出超过 10,000 单或内容上限，请缩小日期范围或增加筛选条件。',
    ACCOUNT_ARCHIVED: '该员工已归档，请刷新员工列表并重新选择。',
    NOT_FOUND: '员工不存在，请刷新后重试。',
    EMPLOYEE_NUMBER_CONFLICT: '该工号已存在，请使用其他工号。',
    SELF_ARCHIVE_FORBIDDEN: '不能归档当前登录账号。',
    LAST_ADMINISTRATOR: '必须至少保留一位在职超级管理员。',
    VALIDATION_FAILED: '填写内容不符合要求，请检查后重试。',
    UNSAFE_MONEY_AMOUNT: '金额超出可安全处理范围，请联系管理员核对。',
    FORBIDDEN: '当前账号不能执行此操作。',
    PASSWORD_CHANGE_REQUIRED: '请先修改初始密码。',
    PASSWORD_REUSE_FORBIDDEN: '新密码不能与当前密码相同。',
    SERVICE_UNAVAILABLE: '服务暂时不可用，请稍后重试。',
    ENTRY_UNAVAILABLE: '填写入口已停用或失效，请联系发送二维码的客服。',
    SUBMISSION_NOT_FOUND: '填单不存在，请返回列表重新查看。',
    SUBMISSION_NOT_PENDING: '填单已确认或删除，请读取最新记录。',
    DUPLICATE_REVIEW_REQUIRED: '疑似重复记录尚未核实或已发生变化，请核对最新记录后再确认接单。',
    SUBMISSION_PRODUCT_TYPE_INVALID: '商品类型不支持，请选择蛋糕或其他。',
    SUBMISSION_QUANTITY_INVALID: '商品数量必须为正整数，请核对每一项商品。',
    SUBMISSION_CAKE_SIZE_REQUIRED: '蛋糕尺寸未填写，请补充蛋糕尺寸。',
    SUBMISSION_TOTAL_REQUIRED: '整单约定金额未填写，请填写并保存核对结果。',
    SUBMISSION_EMPLOYEE_REQUIRED: '尚未选择业绩归属员工，请选择后保存。',
    SUBMISSION_ITEM_ID_CONFLICT: '无法安全关联历史报价，输入已保留。请读取最新填单后重新核对商品。',
    SUBMISSION_PRICES_INVALID: '商品数量与报价行不一致，请重新读取并保存核对结果。',
    ORDER_FINISH_TOO_LATE: '出品时间须比取货时间至少提前 1 小时。',
    ORDER_QUOTE_INCOMPLETE: '请填写订单金额后再登记付款。',
    ORDER_PAID_AMOUNT_LOCKED: '已登记付款，请先撤销付款登记再改价。',
    SUBMISSION_ATTRIBUTION_REFRESH_REQUIRED: '请刷新页面，核对业绩归属后再确认接单。',
    SUBMISSION_REVIEW_REQUIRED: '请先保存核对结果，再确认接单。',
    SUBMISSION_FORBIDDEN: '仅前台和管理人员可以处理客户填单。',
    SUBMISSION_TOO_LARGE: '填写内容过长，请精简商品需求后再提交。',
    SUBMISSION_THROTTLED: '提交过于频繁，请稍后再试。',
    SUBMISSION_TIMEOUT: '提交超时，暂未收到填单回执。',
    SUBMISSION_RECEIPT_INVALID: '未收到有效的填单回执。',
  } as Record<string, string>)[error.code] || (error.status === 429 ? '操作过于频繁，请稍后重试。' : `请求未完成（${error.code}），请核对后重试。`);
}
async function decode<T>(response: Response, started?: number, retryAfter?: string): Promise<T> {
  const body = await response.json().catch(() => null);
  if (started !== undefined && started !== generation) throw new ApiError(401, 'AUTHENTICATION_FAILED');
  if (!response.ok || !body?.success) throw new ApiError(response.status, body?.code || `HTTP_${response.status}`, retryAfter ?? response.headers.get('Retry-After') ?? undefined,
    response.status === 409 && ['DUPLICATE_REVIEW_REQUIRED', 'PACKAGE_IMAGE_CHANGED'].includes(body?.code) ? body.data : undefined);
  if (hasUnsafeMoneyNumber(body.data)) throw new ApiError(502, 'UNSAFE_MONEY_AMOUNT');
  return body.data;
}
async function authPost<T>(path: string, body?: unknown, sessionId?: string): Promise<T> {
  const started = generation;
  const post = async (signal: AbortSignal) => {
    if (started !== generation) throw new ApiError(401, 'AUTHENTICATION_FAILED');
    const csrf = await decode<{ headerName: string }>(await fetch('/api/auth/csrf', { credentials: 'same-origin', cache: 'no-store', signal }), started);
    if (signal.aborted) throw signal.reason;
    const cookie = document.cookie.split('; ').find(value => value.startsWith('XSRF-TOKEN='));
    if (!cookie) throw new ApiError(403, 'CSRF_UNAVAILABLE');
    return decode<T>(await fetch(`/api/auth/${path}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', [csrf.headerName]: decodeURIComponent(cookie.slice('XSRF-TOKEN='.length)),
        ...(sessionId ? { 'X-Wuhou-Session-Id': sessionId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), started);
  };
  return withRequestDeadline(new AbortController().signal, 'AUTH_TIMEOUT', async (signal, _progress, aborted) => {
    // 登录和退出都会写共享 Cookie。等旧响应处理完再发下一次，防止迟到的退出响应清除新凭证。
    if (path !== 'refresh' && typeof navigator !== 'undefined' && navigator.locks)
      return navigator.locks.request('wuhou:auth-cookie', { signal }, () => Promise.race([post(signal), aborted]));
    return post(signal);
  }, 15_000);
}

type Session = { token: Token | null; loading: boolean; error: unknown };
let state: Session = { token: null, loading: true, error: null };
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let refreshing: Promise<Token> | null = null;
const listeners = new Set<() => void>();
function publish(next: Session) { state = next; listeners.forEach(listener => listener()); }
function sessionClaims(accessToken: string) {
  try {
    const parts = accessToken.split('.');
    if (parts.length !== 3) return null;
    const { sub, sid, ver } = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof sub !== 'string' || !sub || typeof sid !== 'string' || !sid || !Number.isSafeInteger(ver) || ver < 0) return null;
    return { sub, sid, ver };
  } catch { return null; }
}
function accept(token: Token) {
  clearTimeout(timer);
  publish({ token, loading: false, error: null });
  timer = setTimeout(() => { void refresh().catch(() => {}); }, Math.max(1000, (token.expiresIn - 60) * 1000));
}
export function forgetSession(error: ApiError | null = null) {
  generation++;
  clearTimeout(timer);
  refreshing = null;
  publish({ token: null, loading: false, error });
}
export function refresh(): Promise<Token> {
  if (state.error instanceof ApiError && state.error.code === 'SESSION_CHANGED') return Promise.reject(state.error);
  if (refreshing) return refreshing;
  const started = generation, previous = state.token;
  const pending = authPost<Token>('refresh').then(token => {
    if (started !== generation) throw new ApiError(401, 'AUTHENTICATION_FAILED');
    // The refresh cookie is shared across tabs. Only the server authorizes requests.
    const next = sessionClaims(token?.accessToken);
    const current = previous && sessionClaims(previous.accessToken);
    if (!next || (previous && (!current || next.sub !== current.sub || next.sid !== current.sid || next.ver !== current.ver))) {
      const failure = new ApiError(401, 'SESSION_CHANGED');
      forgetSession(failure);
      throw failure;
    }
    accept(token); return token;
  }).catch(error => {
    if (started === generation) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) forgetSession();
      else {
        publish({ ...state, loading: false, error });
        timer = setTimeout(() => { void refresh().catch(() => {}); }, 15000);
      }
    }
    throw error;
  }).finally(() => { if (refreshing === pending) refreshing = null; });
  refreshing = pending;
  return pending;
}
export const session = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => state,
  async login(employeeNumber: string, password: string) {
    const currentError = state.error;
    forgetSession(currentError instanceof ApiError && currentError.code === 'SESSION_CHANGED' ? currentError : null);
    const started = generation;
    const token = await authPost<Token>('login', { employeeNumber, password });
    if (!sessionClaims(token?.accessToken)) throw new ApiError(401, 'AUTHENTICATION_FAILED');
    if (started === generation) accept(token);
  },
  async logout() {
    const current = state.token && sessionClaims(state.token.accessToken);
    if (!current) return;
    // 保留失败会话，让用户能重试服务端撤销，避免误报已退出。
    try { await authPost('logout', undefined, current.sid); }
    catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === 'SESSION_CHANGED') {
        forgetSession(error);
        return;
      }
      throw error;
    }
    forgetSession();
  },
};
export async function authenticatedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const started = generation;
  const requireSession = () => { if (started !== generation) throw new ApiError(401, 'AUTHENTICATION_FAILED'); };
  const before = state.token?.accessToken;
  if (!before) throw new ApiError(401, 'AUTHENTICATION_FAILED');
  const send = (token: string) => fetch(`/api${path}`, {
    ...init, credentials: 'same-origin', cache: 'no-store',
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  });
  let response = await send(before);
  requireSession();
  if (response.status === 401 && !init.signal?.aborted) {
    const token = state.token?.accessToken !== before && state.token ? state.token : await refresh();
    requireSession();
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    response = await send(token.accessToken);
    requireSession();
    if (response.status === 401) forgetSession();
  }
  return response;
}
export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<T> {
  const started = generation;
  const multipart = options.body instanceof FormData;
  const response = await authenticatedFetch(path, {
    method: options.method || 'GET', signal: options.signal,
    headers: { ...(options.body === undefined || multipart ? {} : { 'Content-Type': 'application/json' }), ...options.headers },
    body: multipart ? options.body as FormData : options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return decode<T>(response, started);
}
/**
 * GET 读取 JSON，30 秒期限包含认证等待和响应体解析。
 * @param path API 相对路径。
 * @param signal 查询生命周期的取消信号。
 * @returns 当前会话的已解码数据。
 * @throws ApiError 超时或接口失败；调用方取消时保留其取消原因。
 */
export async function readQuery<T>(path: string, signal: AbortSignal): Promise<T> {
  const started = generation;
  const result = await withRequestDeadline(signal, 'READ_TIMEOUT', signal => api<T>(path, { signal }));
  if (started !== generation) throw new ApiError(401, 'AUTHENTICATION_FAILED');
  return result;
}
export type OrderDetailRead = Detail | { denied: ApiError };

export function isReadDenied(error: unknown): error is ApiError {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

export async function readQueryWithDenial<T>(path: string, signal: AbortSignal): Promise<T | { denied: ApiError }> {
  try { return await readQuery<T>(path, signal); }
  catch (error) {
    // Replace sensitive cached data when the server explicitly rejects a read.
    if (isReadDenied(error)) return { denied: error };
    throw error;
  }
}

export function readOrderDetail(id: string, signal: AbortSignal): Promise<OrderDetailRead> {
  return readQueryWithDenial(`/orders/${id}`, signal);
}

export async function writeRequest<T>(path: string, options: { method: string; body?: unknown; signal: AbortSignal; headers?: Record<string, string> }, timeout = 60_000): Promise<T> {
  return withRequestDeadline(options.signal, 'WRITE_TIMEOUT', signal => api<T>(path, { ...options, signal }), timeout);
}
async function withRequestDeadline<T>(signal: AbortSignal, code: string,
  request: (signal: AbortSignal, progress: () => void, aborted: Promise<never>) => Promise<T>, timeout = 30_000): Promise<T> {
  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  const controller = new AbortController();
  let rejectAbort: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  const abort = (reason: unknown) => { controller.abort(reason); rejectAbort(controller.signal.reason); };
  const cancel = () => abort(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  signal.addEventListener('abort', cancel, { once: true });
  const expire = () => abort(new ApiError(408, code));
  let deadline = setTimeout(expire, timeout);
  const progress = () => {
    if (controller.signal.aborted) return;
    clearTimeout(deadline);
    deadline = setTimeout(expire, timeout);
  };
  try {
    return await Promise.race([request(controller.signal, progress, aborted), aborted]);
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(deadline); signal.removeEventListener('abort', cancel);
  }
}

/** 导出只限制连续无进度的时间，文件传输期间继续核对取消信号和登录会话。 */
export async function fetchExport(path: string, format: 'xlsx' | 'zip', options: RequestInit & { signal: AbortSignal }) {
  const started = generation;
  const type = format === 'zip' ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  return withRequestDeadline(options.signal, 'EXPORT_TIMEOUT', async (signal, progress) => {
    const response = await authenticatedFetch(path, { ...options, signal });
    progress();
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new ApiError(response.status, error?.code || `HTTP_${response.status}`);
    }
    if (response.headers.get('Content-Type')?.split(';')[0].trim() !== type) throw new ApiError(502, 'INVALID_EXPORT_RESPONSE');
    const body = response.body;
    // 直接交给浏览器生成 Blob，避免在脚本中另外持有整份 ZIP。
    const file = body && typeof TransformStream !== 'undefined'
      ? new Response(body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (chunk.byteLength) progress();
          controller.enqueue(chunk);
        },
      }), { signal }), { headers: response.headers })
      : response;
    const blob = await file.blob();
    if (started !== generation) throw new ApiError(401, 'AUTHENTICATION_FAILED');
    if (!blob.size) throw new ApiError(502, 'INVALID_EXPORT_RESPONSE');
    return { blob, disposition: response.headers.get('Content-Disposition') };
  }, 120_000);
}

const IMAGE_READ_LIMIT = 2;
const IMAGE_READ_WAITING_LIMIT = 32;
const imageReadsWaiting = new Set<() => void>();
let imageReads = 0;

async function reserveImageRead(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (imageReads < IMAGE_READ_LIMIT) {
    imageReads++;
    return;
  }
  if (imageReadsWaiting.size >= IMAGE_READ_WAITING_LIMIT) throw new ApiError(503, 'IMAGE_DOWNLOAD_BUSY');
  await new Promise<void>((resolve, reject) => {
    function acquire() {
      signal.removeEventListener('abort', cancel);
      imageReadsWaiting.delete(acquire);
      resolve();
    }
    function cancel() {
      imageReadsWaiting.delete(acquire);
      reject(signal.reason);
    }
    imageReadsWaiting.add(acquire);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export async function fetchPackageImage(path: string, signal: AbortSignal, publicImage = false) {
  return withRequestDeadline(signal, 'READ_TIMEOUT', async signal => {
    await reserveImageRead(signal);
    try {
      signal.throwIfAborted();
      const response = publicImage ? await fetch(`/api${path}`, { credentials: 'omit', cache: 'no-store', signal })
        : await authenticatedFetch(path, { signal });
      if (!response.ok) return await decode<never>(response);
      return await response.blob();
    } finally {
      const next = imageReadsWaiting.values().next().value;
      if (next) next();
      else imageReads--;
    }
  });
}
export async function publicApi<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<T> {
  return decode<T>(await fetch(`/api${path}`, {
    method: options.method || 'GET', credentials: 'omit', cache: 'no-store', signal: options.signal,
    headers: { ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }));
}
export function readPublicOrderEntry(token: string, signal: AbortSignal) {
  return withRequestDeadline(signal, 'READ_TIMEOUT', signal =>
    publicApi<{ ownerName: string }>(`/public/order-entries/${encodeURIComponent(token)}`, { signal }));
}
export async function missingPublicImages(base: string, images: { item: string; id: string }[], signal: AbortSignal) {
  if (!images.length) return new Set<string>();
  const ids = new Set(images.map(image => image.id));
  const missing = await withRequestDeadline(signal, 'READ_TIMEOUT', signal =>
    publicApi<unknown>(`${base}/images/status`, { method: 'POST', signal,
      body: images.map(({ item, id }) => ({ itemId: item, imageId: id })) }));
  if (!Array.isArray(missing) || missing.some(id => typeof id !== 'string' || !ids.has(id)))
    throw new ApiError(502, 'SERVICE_UNAVAILABLE');
  return new Set<string>(missing);
}
export async function submitPublicOrder(token: string, key: string, content: SubmissionContent, signal: AbortSignal) {
  const receipt = await withRequestDeadline(signal, 'SUBMISSION_TIMEOUT', signal =>
    publicApi<{ submissionId: string; submissionNo: string }>(`/public/order-entries/${encodeURIComponent(token)}/submissions`, {
      method: 'POST', body: content, headers: { 'Idempotency-Key': key }, signal,
    }));
  if (typeof receipt?.submissionId !== 'string'
      || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(receipt.submissionId)
      || receipt.submissionNo !== `F${receipt.submissionId}`)
    throw new ApiError(502, 'SUBMISSION_RECEIPT_INVALID');
  return receipt;
}
export function uploadSubmissionImage(path: string, file: File, signal: AbortSignal, publicImage: boolean) {
  const body = new FormData();
  body.append('file', file);
  if (!publicImage) return writeRequest<string>(path, { method: 'POST', body, signal });
  return withRequestDeadline(signal, 'SUBMISSION_TIMEOUT', async signal => {
    const response = await fetch(`/api${path}`, { method: 'POST', credentials: 'omit', cache: 'no-store', body, signal });
    return decode<string>(response, undefined, response.headers.get('Retry-After') ?? undefined);
  }, 60_000);
}
export async function uploadOrderImage(orderId: string, file: File, itemId: string, signal?: AbortSignal, requestId?: string): Promise<OrderImage> {
  const body = new FormData();
  body.append('file', file);
  if (itemId) body.append('itemId', itemId);
  return writeRequest<OrderImage>(`/orders/${orderId}/images`, { method: 'POST', body, signal: signal ?? new AbortController().signal, headers: requestId ? { 'Idempotency-Key': requestId } : undefined });
}
export async function fetchOrderImage(orderId: string, imageId: string, signal: AbortSignal): Promise<Blob> {
  return fetchPackageImage(`/orders/${orderId}/images/${imageId}`, signal);
}
