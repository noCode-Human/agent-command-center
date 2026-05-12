import { spawn } from 'node:child_process';
import { tasks } from './db.mjs';

const processes = new Map();  // taskId → ChildProcess
const subs      = new Map();  // taskId → Set<Response>

export function subscribe(taskId, res) {
  if (!subs.has(taskId)) subs.set(taskId, new Set());
  subs.get(taskId).add(res);
  res.on('close', () => subs.get(taskId)?.delete(res));
}

function emit(taskId, event, data) {
  const set = subs.get(taskId);
  if (!set?.size) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  set.forEach(res => res.write(msg));
}

function finish(taskId, status, exitCode, output) {
  clearTimeout(flushTimers.get(taskId));
  flushTimers.delete(taskId);
  processes.delete(taskId);
  tasks.update(taskId, { status, output, exit_code: exitCode ?? -1, completed_at: Date.now() });
  emit(taskId, 'done', { status, exit_code: exitCode });
  subs.get(taskId)?.forEach(res => res.end());
  subs.delete(taskId);
}

// Debounced DB flush — write output every 2s to avoid excessive writes
const flushTimers = new Map();
const outputBuffers = new Map();

function scheduleFlush(taskId) {
  clearTimeout(flushTimers.get(taskId));
  flushTimers.set(taskId, setTimeout(() => {
    const buf = outputBuffers.get(taskId);
    if (buf !== undefined) tasks.update(taskId, { output: buf });
  }, 2000));
}

export function run(task, agent) {
  if (processes.has(task.id)) return;

  const cwd = task.working_dir || agent.working_dir || process.cwd();
  const raw = (task.description?.trim() || task.title)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
  const cmd = agent.command_template.replace('{prompt}', raw);

  tasks.update(task.id, { status: 'running', started_at: Date.now(), output: '' });
  outputBuffers.set(task.id, '');
  emit(task.id, 'status', { status: 'running' });

  // stdio: stdin ignored so agents don't hang waiting for input that never arrives
  const proc = spawn(cmd, { shell: true, cwd, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  processes.set(task.id, proc);

  const onData = chunk => {
    const text = chunk.toString();
    outputBuffers.set(task.id, (outputBuffers.get(task.id) || '') + text);
    emit(task.id, 'output', { text });
    scheduleFlush(task.id);
  };

  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  proc.on('exit', code => {
    finish(task.id, code === 0 ? 'done' : 'failed', code, outputBuffers.get(task.id) || '');
    outputBuffers.delete(task.id);
  });

  proc.on('error', err => {
    const errMsg = `\n[Error: ${err.message}]\n`;
    const output = (outputBuffers.get(task.id) || '') + errMsg;
    emit(task.id, 'output', { text: errMsg });
    finish(task.id, 'failed', -1, output);
    outputBuffers.delete(task.id);
  });
}

export function cancel(taskId) {
  const proc = processes.get(taskId);
  if (!proc) return false;
  proc.kill('SIGTERM');
  finish(taskId, 'cancelled', null, outputBuffers.get(taskId) || '');
  outputBuffers.delete(taskId);
  return true;
}

export function isRunning(taskId) {
  return processes.has(taskId);
}
