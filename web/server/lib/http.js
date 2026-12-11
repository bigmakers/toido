// エラー型・共通ヘルパー。
import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message = '入力内容が正しくありません。', code = 'invalid_input') =>
  new HttpError(400, code, message);
export const notFound = (message = '見つかりませんでした。', code = 'not_found') =>
  new HttpError(404, code, message);
export const forbidden = (message = 'この操作を行う権限がありません。', code = 'forbidden') =>
  new HttpError(403, code, message);
export const conflict = (code, message) => new HttpError(409, code, message);

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');

/** async ハンドラの例外を next() に流す。 */
export const ah = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.then === 'function') r.catch(next);
  } catch (err) {
    next(err);
  }
};
