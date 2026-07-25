import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readConfig } from './config';
import { AbyError } from './errors';

export type HealthScanState = 'running' | 'completed' | 'failed';

export interface HealthScanResult {
  assetId: string;
  objectKey: string;
  status: 'ok' | 'missing' | 'error';
  error?: string;
}

export interface HealthScan {
  id: string;
  ownerId: string;
  state: HealthScanState;
  total: number;
  checked: number;
  results: HealthScanResult[];
  error?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

type HealthScanPatch = Partial<Pick<HealthScan, 'state' | 'checked' | 'results' | 'error' | 'finishedAt'>>;

function mapHealthScan(row: any): HealthScan {
  return {
    id: row.id, ownerId: row.owner_id, state: row.state,
    total: Number(row.total), checked: Number(row.checked), results: row.results ?? [],
    ...(row.error ? { error: row.error } : {}),
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.finished_at ? { finishedAt: new Date(row.finished_at).toISOString() } : {})
  };
}

export class HealthScanRepository {
  readonly #pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.#pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
  }

  async create(ownerId: string, total: number): Promise<{ scan: HealthScan; created: boolean }> {
    try {
      const result = await this.#pool.query(
        `INSERT INTO aby.health_scans (id, owner_id, total) VALUES ($1, $2, $3) RETURNING *`,
        [randomUUID(), ownerId, total]
      );
      return { scan: mapHealthScan(result.rows[0]), created: true };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        const existing = await this.getLatest(ownerId);
        if (existing) return { scan: existing, created: false };
      }
      throw error;
    }
  }

  async get(ownerId: string, id: string): Promise<HealthScan | null> {
    const result = await this.#pool.query(
      'SELECT * FROM aby.health_scans WHERE id=$1 AND owner_id=$2',
      [id, ownerId]
    );
    return result.rows[0] ? mapHealthScan(result.rows[0]) : null;
  }

  async getLatest(ownerId: string): Promise<HealthScan | null> {
    const result = await this.#pool.query(
      'SELECT * FROM aby.health_scans WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 1',
      [ownerId]
    );
    return result.rows[0] ? mapHealthScan(result.rows[0]) : null;
  }

  async update(ownerId: string, id: string, patch: HealthScanPatch): Promise<HealthScan> {
    const current = await this.get(ownerId, id);
    if (!current) throw new AbyError('health_scan_not_found', 'Health scan not found', 404);
    const next = { ...current, ...patch };
    const result = await this.#pool.query(
      `UPDATE aby.health_scans SET state=$1, checked=$2, results=$3, error=$4, finished_at=$5, updated_at=now()
       WHERE id=$6 AND owner_id=$7 RETURNING *`,
      [next.state, next.checked, JSON.stringify(next.results), next.error ?? null, next.finishedAt ?? null, id, ownerId]
    );
    return mapHealthScan(result.rows[0]);
  }
}

let repository: HealthScanRepository | undefined;
export function getHealthScanRepository() {
  if (repository) return repository;
  const config = readConfig();
  if (!config.DATABASE_URL) {
    throw new AbyError('health_scan_database_required', 'Health scans require PostgreSQL', 503);
  }
  repository = new HealthScanRepository(config.DATABASE_URL);
  return repository;
}
