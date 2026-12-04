import { safeParse, safeStringify, type StoredRun } from '../core/serialize';
import type { StoredRepair } from '../core/repair';

const DB_NAME = 'grammar-forest-workbench';
const DB_VERSION = 2;
const STORE_EXPERIMENTS = 'experiments';
const STORE_RUNS = 'runs';
const STORE_REPAIRS = 'repairs';

export interface ExperimentRecord {
  id: string;
  name: string;
  draft: string;
  input: string;
  draftVersion: number;
  inputVersion: number;
  createdAt: string;
  updatedAt: string;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境没有 IndexedDB（仅影响本地保存，解析功能不受影响）'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_EXPERIMENTS)) {
        const store = db.createObjectStore(STORE_EXPERIMENTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORE_RUNS)) {
        const store = db.createObjectStore(STORE_RUNS, { keyPath: 'id' });
        store.createIndex('experimentId', 'experimentId');
      }
      if (!db.objectStoreNames.contains(STORE_REPAIRS)) {
        const store = db.createObjectStore(STORE_REPAIRS, { keyPath: 'id' });
        store.createIndex('experimentId', 'experimentId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(storeName, mode);
        const req = fn(t.objectStore(storeName));
        req.onsuccess = () => {
          t.oncomplete = () => {
            db.close();
            resolve(req.result);
          };
        };
        req.onerror = () => {
          db.close();
          reject(req.error);
        };
        t.onerror = () => {
          db.close();
          reject(t.error);
        };
      }),
  );
}

export const experimentsDB = {
  async list(): Promise<ExperimentRecord[]> {
    const rows = await tx<ExperimentRecord[]>(STORE_EXPERIMENTS, 'readonly', (s) => s.getAll() as IDBRequest<ExperimentRecord[]>);
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async put(rec: ExperimentRecord): Promise<void> {
    await tx(STORE_EXPERIMENTS, 'readwrite', (s) => s.put(rec));
  },

  async remove(id: string): Promise<void> {
    await tx(STORE_EXPERIMENTS, 'readwrite', (s) => s.delete(id));
    const runs = await this.listRuns(id);
    for (const r of runs) {
      await tx(STORE_RUNS, 'readwrite', (s) => s.delete(r.id));
    }
  },

  async listRuns(experimentId: string): Promise<StoredRun[]> {
    const all = await this.listAllRuns();
    return all.filter((r) => r.experimentId === experimentId);
  },

  async listAllRuns(): Promise<StoredRun[]> {
    // 页面刷新后实验 id 会重新生成，因此恢复入口按全局列出全部留档；
    // 存储记录是 { id, experimentId, payload } 包装，需解码 payload 复活（含 bigint）
    const rows = await tx<
      { id: string; experimentId: string; payload: string }[]
    >(STORE_RUNS, 'readonly', (s) =>
      s.getAll() as IDBRequest<{ id: string; experimentId: string; payload: string }[]>,
    );
    return rows
      .map((row) => safeParse(row.payload) as StoredRun)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async saveRun(run: StoredRun): Promise<void> {
    // 结构化克隆无法处理 bigint：先安全编码为 JSON 字符串再存，读回复活
    const encoded = safeStringify(run);
    await tx(STORE_RUNS, 'readwrite', (s) => s.put({ id: run.id, experimentId: run.experimentId, payload: encoded }));
  },

  async loadRun(runId: string): Promise<StoredRun | null> {
    const row = await tx<{ id: string; experimentId: string; payload: string } | undefined>(
      STORE_RUNS,
      'readonly',
      (s) => s.get(runId) as IDBRequest<{ id: string; experimentId: string; payload: string } | undefined>,
    );
    if (!row) return null;
    return safeParse(row.payload) as StoredRun;
  },

  // ---- 文法修复留档（含原错误输入快照、脚本、修复树与核验结果）----

  async listRepairs(): Promise<StoredRepair[]> {
    const rows = await tx<
      { id: string; experimentId: string; payload: string }[]
    >(STORE_REPAIRS, 'readonly', (s) =>
      s.getAll() as IDBRequest<{ id: string; experimentId: string; payload: string }[]>,
    );
    return rows
      .map((row) => safeParse(row.payload) as StoredRepair)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async saveRepair(rec: StoredRepair): Promise<void> {
    const encoded = safeStringify(rec);
    await tx(STORE_REPAIRS, 'readwrite', (s) =>
      s.put({ id: rec.id, experimentId: rec.experimentId, payload: encoded }),
    );
  },

  async loadRepair(repairId: string): Promise<StoredRepair | null> {
    const row = await tx<{ id: string; experimentId: string; payload: string } | undefined>(
      STORE_REPAIRS,
      'readonly',
      (s) =>
        s.get(repairId) as IDBRequest<{ id: string; experimentId: string; payload: string } | undefined>,
    );
    if (!row) return null;
    return safeParse(row.payload) as StoredRepair;
  },

  async removeRepair(repairId: string): Promise<void> {
    await tx(STORE_REPAIRS, 'readwrite', (s) => s.delete(repairId));
  },
};
