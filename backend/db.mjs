import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'tasks.db'));

db.exec(`PRAGMA journal_mode = WAL`);
db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    description  TEXT DEFAULT '',
    agent_id     TEXT,
    working_dir  TEXT,
    status       TEXT DEFAULT 'backlog',
    output       TEXT DEFAULT '',
    exit_code    INTEGER,
    created_at   INTEGER NOT NULL,
    started_at   INTEGER,
    completed_at INTEGER
  )
`);

export const tasks = {
  create({ id, title, description = '', agent_id = null, working_dir = null }) {
    db.prepare(`
      INSERT INTO tasks (id, title, description, agent_id, working_dir, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, title, description, agent_id, working_dir, Date.now());
    return this.get(id);
  },

  get(id) {
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  },

  list() {
    return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
  },

  update(id, fields) {
    const allowed = ['title', 'description', 'agent_id', 'working_dir', 'status',
                     'output', 'exit_code', 'started_at', 'completed_at'];
    const valid = Object.fromEntries(
      Object.entries(fields).filter(([k, v]) => allowed.includes(k) && v !== undefined)
    );
    const keys = Object.keys(valid);
    if (!keys.length) return this.get(id);
    const sets = keys.map(k => `${k} = ?`).join(', ');
    const vals = [...keys.map(k => valid[k] ?? null), id];
    db.prepare(`UPDATE tasks SET ${sets} WHERE id = ?`).run(...vals);
    return this.get(id);
  },

  delete(id) {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  },
};
