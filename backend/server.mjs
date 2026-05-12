import express from 'express';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tasks } from './db.mjs';
import { getAgents, getAgent } from './agents.mjs';
import { run, cancel, subscribe, isRunning } from './runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT ?? 3333;

app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

// ── Agents ────────────────────────────────────────────────────────────

app.get('/api/agents', (_req, res) => res.json(getAgents()));

// ── Tasks ─────────────────────────────────────────────────────────────

app.get('/api/tasks', (_req, res) => res.json(tasks.list()));

app.get('/api/tasks/:id', (req, res) => {
  const t = tasks.get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  res.json(t);
});

app.post('/api/tasks', (req, res) => {
  const { title, description, agent_id, working_dir } = req.body;
  if (!title?.trim()) return res.status(400).json({ error: 'title required' });
  res.status(201).json(tasks.create({
    id: randomUUID(),
    title: title.trim(),
    description,
    agent_id,
    working_dir,
  }));
});

app.patch('/api/tasks/:id', (req, res) => {
  if (!tasks.get(req.params.id)) return res.status(404).json({ error: 'Not found' });
  res.json(tasks.update(req.params.id, req.body));
});

app.delete('/api/tasks/:id', (req, res) => {
  if (!tasks.get(req.params.id)) return res.status(404).json({ error: 'Not found' });
  if (isRunning(req.params.id)) cancel(req.params.id);
  tasks.delete(req.params.id);
  res.status(204).end();
});

// ── Dispatch ──────────────────────────────────────────────────────────

app.post('/api/tasks/:id/run', (req, res) => {
  let task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (isRunning(task.id)) return res.status(409).json({ error: 'Already running' });

  const agentId = req.body.agent_id || task.agent_id;
  if (!agentId) return res.status(400).json({ error: 'No agent assigned' });

  const agent = getAgent(agentId);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  if (!agent.available) return res.status(503).json({ error: `${agent.name} not found on this machine` });

  const patch = {};
  if (agentId !== task.agent_id) patch.agent_id = agentId;
  if (req.body.working_dir !== undefined) patch.working_dir = req.body.working_dir || null;
  if (Object.keys(patch).length) tasks.update(task.id, patch);

  task = tasks.get(task.id);
  run(task, agent);
  res.json(tasks.get(task.id));
});

app.post('/api/tasks/:id/cancel', (req, res) => {
  if (!tasks.get(req.params.id)) return res.status(404).json({ error: 'Not found' });
  if (!cancel(req.params.id)) return res.status(409).json({ error: 'Not running' });
  res.json(tasks.get(req.params.id));
});

// ── SSE stream ────────────────────────────────────────────────────────

app.get('/api/tasks/:id/stream', (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  if (!isRunning(task.id)) {
    // Already finished — send full output + done event and close
    if (task.output) res.write(`event: output\ndata: ${JSON.stringify({ text: task.output })}\n\n`);
    res.write(`event: done\ndata: ${JSON.stringify({ status: task.status, exit_code: task.exit_code })}\n\n`);
    res.end();
    return;
  }

  // Running — subscribe to new chunks only (client has current output from task state)
  subscribe(task.id, res);
});

// ── Directory browser ─────────────────────────────────────────────────

app.get('/api/browse', (req, res) => {
  const dir = path.resolve(req.query.path || homedir());
  try {
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => e.name)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const parent = path.dirname(dir) !== dir ? path.dirname(dir) : null;
    res.json({ path: dir, parent, dirs });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ── Health ────────────────────────────────────────────────────────────

app.get('/api/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`◆ Agent Command Center → http://127.0.0.1:${PORT}`);
});
