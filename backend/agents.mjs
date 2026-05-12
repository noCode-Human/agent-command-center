import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadConfig() {
  const custom = path.join(ROOT, 'agents.json');
  const fallback = path.join(ROOT, 'agents.example.json');
  return JSON.parse(readFileSync(existsSync(custom) ? custom : fallback, 'utf8'));
}

function isAvailable(detectCmd) {
  try {
    execSync(detectCmd, { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

let cache = null;
let cacheTs = 0;
const TTL = 30_000;

export function getAgents() {
  const now = Date.now();
  if (cache && now - cacheTs < TTL) return cache;
  cache = Object.values(loadConfig()).map(a => ({
    ...a,
    available: isAvailable(a.detect || `which ${a.id}`),
  }));
  cacheTs = now;
  return cache;
}

export function getAgent(id) {
  return getAgents().find(a => a.id === id) ?? null;
}
