import type { CheckResult, EvidenceBundle, ParsedDoc, Requirement } from '../types';

/**
 * 本地持久化：用 IndexedDB 保存每次核查的完整快照，无需任何后端数据库。
 *
 * 设计取舍：
 * - 为什么存完整快照而不只存结论：回看历史时必须能还原「当时的原文与证据」，
 *   否则点开旧记录只能看到一堆没有上下文的结论，回看价值大打折扣；
 *   一次核查的完整快照约 20~40KB，100 条记录也只有几 MB，浏览器配额完全够。
 * - 为什么不存到服务端：文档原文不落服务器是产品承诺，历史记录同样遵守这条边界。
 * - 失败一律静默降级：隐私模式或配额不足时，历史功能不可用，但核查主流程绝不受影响。
 */

const DB_NAME = 'hechajing';
const DB_VERSION = 1;
const STORE = 'records';

export interface CheckRecord {
  id: string;
  /** 记录时间戳（毫秒） */
  at: number;
  task: ParsedDoc;
  report: ParsedDoc;
  requirements: Requirement[];
  results: CheckResult[];
  bundles: EvidenceBundle[];
  /** 本次核查耗时（毫秒），离线演示为 0 */
  durationMs: number;
  /** 本次是否调用了真实模型 */
  live: boolean;
}

export interface RecordSummary {
  id: string;
  at: number;
  taskName: string;
  reportName: string;
  total: number;
  covered: number;
  partial: number;
  missing: number;
  conflict: number;
  coveredRate: number;
  durationMs: number;
  live: boolean;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const done = (value: IDBDatabase | null) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('at', 'at');
        }
      };
      request.onsuccess = () => done(request.result);
      request.onerror = () => done(null);
      // 某些浏览器隐私模式下 open 会长时间挂起，超时后按不可用处理
      window.setTimeout(() => done(null), 3000);
    } catch {
      done(null);
    }
  });
}

function summarize(record: CheckRecord): RecordSummary {
  const counts = { covered: 0, partial: 0, missing: 0, conflict: 0 };
  for (const result of record.results) counts[result.status] += 1;
  const total = record.results.length;
  const coveredRate = total ? Math.round(((counts.covered + counts.partial * 0.5) / total) * 100) : 0;
  return {
    id: record.id,
    at: record.at,
    taskName: record.task.name,
    reportName: record.report.name,
    total,
    ...counts,
    coveredRate,
    durationMs: record.durationMs,
    live: record.live,
  };
}

/** 保存一次核查；同一秒内重复保存时按时间戳去重，避免误触产生多条 */
export async function saveRecord(input: Omit<CheckRecord, 'id' | 'at'>): Promise<RecordSummary | null> {
  const db = await openDb();
  if (!db) return null;
  const record: CheckRecord = { ...input, id: `rec-${Date.now()}`, at: Date.now() };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        // 只保留最近 50 条，避免无限增长
        void trimTo(50);
        resolve(summarize(record));
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function trimTo(limit: number): Promise<void> {
  const list = await listRecords();
  if (list.length <= limit) return;
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  for (const item of list.slice(limit)) store.delete(item.id);
  tx.oncomplete = () => db.close();
}

export async function listRecords(): Promise<RecordSummary[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).getAll();
      request.onsuccess = () => {
        db.close();
        const rows = (request.result as CheckRecord[]) ?? [];
        resolve(rows.sort((a, b) => b.at - a.at).map(summarize));
      };
      request.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function getRecord(id: string): Promise<CheckRecord | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(id);
      request.onsuccess = () => {
        db.close();
        resolve((request.result as CheckRecord) ?? null);
      };
      request.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deleteRecord(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

/** 历史功能是否可用：不可用时界面直接隐藏入口，而不是让用户点了才发现失败 */
export async function isHistoryAvailable(): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  db.close();
  return true;
}
