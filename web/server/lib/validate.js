// 入力検証ヘルパー。違反は 400 invalid_input。
import { badRequest } from './http.js';

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** 文字数（コードポイント単位）。 */
export const charLen = (s) => [...s].length;

/**
 * 文字列を検証して返す。
 * opts: { min, max, trim=true, multiline=false, label }
 */
export function str(value, { min = 0, max, trim = true, multiline = false, label = '入力' } = {}) {
  if (typeof value !== 'string') throw badRequest(`${label}は文字列で指定してください。`);
  let v = trim ? value.trim() : value;
  if (multiline) v = v.replace(/\r\n?/g, '\n');
  if (CONTROL.test(v) || (!multiline && /[\r\n\t]/.test(v))) {
    throw badRequest(`${label}に使用できない文字が含まれています。`);
  }
  const n = charLen(v);
  if (n < min) throw badRequest(min <= 1 ? `${label}を入力してください。` : `${label}は${min}文字以上で入力してください。`);
  if (max !== undefined && n > max) throw badRequest(`${label}は${max}文字以内で入力してください。`);
  return v;
}

export function optStr(value, opts) {
  if (value === undefined || value === null) return undefined;
  return str(value, opts);
}

export function int(value, { min, max, label = '数値' } = {}) {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw badRequest(`${label}は整数で指定してください。`);
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    throw badRequest(`${label}は${min}〜${max}の範囲で指定してください。`);
  }
  return value;
}

export function bool(value, label = '値') {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw badRequest(`${label}は true / false で指定してください。`);
}

/** 'YYYY-MM-DD' か null。 */
export function date(value, label = '日付') {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw badRequest(`${label}は YYYY-MM-DD 形式で指定してください。`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw badRequest(`${label}が正しくありません。`);
  }
  return value;
}

export function id(value, label = 'ID') {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw badRequest(`${label}が正しくありません。`);
  }
  return value;
}

export function body(req) {
  const b = req.body;
  if (b === undefined) return {};
  if (b === null || typeof b !== 'object' || Array.isArray(b)) throw badRequest('JSONオブジェクトを送ってください。');
  return b;
}
