#!/usr/bin/env node
// SIMULATED test traffic for the local Agent Office 3D service (npm run simulate).
//
// Posts IngestEnvelopes with source:'simulator' to POST /api/events/claude-code,
// shaped exactly like the sanitized payloads integrations/claude-code/hook.mjs
// sends. Every resulting agent is flagged `simulated` by the service.
//
// Usage: npm run simulate -- [--speed <x>] [--loop] [--sessions <n>] [--port <n>]
import crypto from 'node:crypto';
import { readConfig, effectivePort, DEFAULT_HOST } from './lib/paths.mjs';

const TOKEN_HEADER = 'x-agent-office-token';
const PROJECT_CWD = '/simulated/simulated-project';

const HELP = `Agent Office 3D — event simulator (SIMULATED DATA, not a real agent)

Usage: npm run simulate -- [options]

Options:
  --speed <x>      Playback speed multiplier (default 1; e.g. 2 = twice as fast)
  --sessions <n>   Number of concurrent simulated sessions (default 1, max 8)
  --loop           Repeat the scenario with fresh sessions until Ctrl+C
  --port <n>       Service port (default: from config / AGENT_OFFICE_PORT)
  -h, --help       Show this help
`;

function parseArgs(argv) {
  const out = { speed: 1, sessions: 1, loop: false, port: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const [flag, inline] = raw.startsWith('--') && raw.includes('=') ? [raw.slice(0, raw.indexOf('=')), raw.slice(raw.indexOf('=') + 1)] : [raw, undefined];
    const value = () => {
      if (inline !== undefined) return inline;
      const next = argv[++i];
      if (next === undefined) fail(`Missing value for ${flag}`);
      return next;
    };
    switch (flag) {
      case '--speed': {
        const v = Number(value());
        if (!Number.isFinite(v) || v <= 0 || v > 100) fail('--speed must be a number between 0 and 100');
        out.speed = v;
        break;
      }
      case '--sessions': {
        const v = Number(value());
        if (!Number.isInteger(v) || v < 1 || v > 8) fail('--sessions must be an integer between 1 and 8');
        out.sessions = v;
        break;
      }
      case '--port': {
        const v = Number(value());
        if (!Number.isInteger(v) || v < 1 || v > 65535) fail('--port must be between 1 and 65535');
        out.port = v;
        break;
      }
      case '--loop':
        out.loop = true;
        break;
      case '-h':
      case '--help':
        out.help = true;
        break;
      default:
        fail(`Unknown option: ${raw}\n\n${HELP}`);
    }
  }
  return out;
}

function fail(msg) {
  console.error(msg);
  process.exit(2);
}

const hex = (bytes) => crypto.randomBytes(bytes).toString('hex');
const agentId = () => `a${hex(8)}`; // same shape as Claude Code agent ids (a + 16 hex)
const toolUseId = () => `toolu_sim${crypto.randomBytes(16).toString('base64url').replace(/[-_]/g, '').slice(0, 18)}`;

/**
 * One scripted session: SessionStart, a prompt, a few tools, a permission
 * wait, 3 parallel subagents (one hits a tool failure), Stop, then SessionEnd.
 * Returns [offsetMs, payload] pairs.
 */
export function buildScenario() {
  const session_id = crypto.randomUUID();
  const base = { session_id, cwd: PROJECT_CWD };
  const steps = [];
  const at = (t, payload) => steps.push([t, { ...base, ...payload }]);
  const tool = (t, dur, tool_name, extra = {}) => {
    const id = toolUseId();
    at(t, { hook_event_name: 'PreToolUse', tool_name, tool_use_id: id, ...extra });
    at(t + dur, { hook_event_name: 'PostToolUse', tool_name, tool_use_id: id, ...extra });
  };

  at(0, { hook_event_name: 'SessionStart', source: 'startup' });
  at(1500, { hook_event_name: 'UserPromptSubmit' });
  tool(2600, 700, 'Read');
  tool(3600, 600, 'Grep');
  tool(4500, 500, 'Glob');

  // Permission wait: Bash needs approval, the user takes a few seconds.
  const bashId = toolUseId();
  at(5400, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: bashId });
  at(5700, { hook_event_name: 'Notification', notification_type: 'permission_prompt' });
  at(10_500, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: bashId });

  // Three subagents launched in parallel via the Agent tool.
  const subagents = [
    { description: 'Explore the auth module', subagent_type: 'Explore', tools: ['Glob', 'Grep', 'Read', 'Read'], fail: false },
    { description: 'Review API route handlers', subagent_type: 'general-purpose', tools: ['Read', 'Grep', 'Read'], fail: true },
    { description: 'Draft unit tests for parser', subagent_type: 'general-purpose', tools: ['Read', 'Write', 'Bash', 'Edit'], fail: false },
  ];
  let stopAt = 0;
  subagents.forEach((sa, i) => {
    const launchId = toolUseId();
    const id = agentId();
    const t0 = 11_500 + i * 400;
    const detail = { description: sa.description, subagent_type: sa.subagent_type };
    at(t0, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: launchId, tool_detail: detail });
    const sub = { agent_id: id, agent_type: sa.subagent_type };
    at(t0 + 350, { hook_event_name: 'SubagentStart', ...sub });
    let t = t0 + 1200 + i * 300;
    sa.tools.forEach((name, j) => {
      const dur = 900 + ((i + j) % 3) * 700;
      const tid = toolUseId();
      at(t, { hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: tid, ...sub });
      if (sa.fail && j === 1) {
        at(t + 400, { hook_event_name: 'PostToolUseFailure', tool_name: name, tool_use_id: tid, error_kind: 'not_found', is_interrupt: false, ...sub });
      } else {
        at(t + dur, { hook_event_name: 'PostToolUse', tool_name: name, tool_use_id: tid, ...sub });
      }
      t += dur + 600;
    });
    at(t + 400, { hook_event_name: 'SubagentStop', ...sub });
    at(t + 1100, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: launchId, tool_detail: detail });
    stopAt = Math.max(stopAt, t + 1100);
  });

  tool(stopAt + 900, 1200, 'Edit');
  at(stopAt + 3000, { hook_event_name: 'Stop' });
  // The session stays open (idle) for a while, then the user exits.
  at(stopAt + 25_000, { hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });

  steps.sort((a, b) => a[0] - b[0]);
  return { sessionId: session_id, steps };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  console.log('');
  console.log('  ==============================================');
  console.log('   SIMULATED EVENTS — not a real agent');
  console.log('   EVENTOS SIMULADOS — não é um agente real');
  console.log('  ==============================================');
  console.log('');

  const cfg = readConfig();
  if (!cfg) {
    console.error('  No Agent Office 3D config found (token missing).');
    console.error('  Run "npm run setup" or "npm start" once first, then try again.');
    process.exit(1);
  }
  const port = opts.port ?? effectivePort(cfg);
  const base = `http://${DEFAULT_HOST}:${port}`;

  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
    const body = await res.json();
    if (!res.ok || body?.name !== 'agent-office-3d') throw new Error('unexpected response');
  } catch {
    console.error(`  The Agent Office 3D service is not reachable at ${base}.`);
    console.error('  Start it with "npm start" (or "npm run dev") and run this again.');
    process.exit(1);
  }

  let stopped = false;
  let sent = 0;
  const post = async (payload) => {
    if (stopped) return;
    const envelope = { v: 1, source: 'simulator', ts: Date.now(), payload };
    let res;
    try {
      res = await fetch(`${base}/api/events/claude-code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: cfg.token },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      console.error('  Lost connection to the service. Stopping.');
      process.exit(1);
    }
    if (res.status === 401 || res.status === 403) {
      console.error(`  The service rejected the token (HTTP ${res.status}). Was the config regenerated? Restart the service.`);
      process.exit(1);
    }
    if (res.status === 404) {
      console.error('  The service has no claude-code adapter (HTTP 404). Is it up to date?');
      process.exit(1);
    }
    if (res.status !== 202) console.error(`  Unexpected HTTP ${res.status} (continuing).`);
    sent += 1;
  };

  const runSession = async (index, delayMs) => {
    await sleep(delayMs / opts.speed);
    const { sessionId, steps } = buildScenario();
    console.log(`  [sim ${index + 1}] session ${sessionId.slice(0, 8)} started (${steps.length} events)`);
    const start = Date.now();
    for (const [offset, payload] of steps) {
      if (stopped) return;
      const wait = start + offset / opts.speed - Date.now();
      if (wait > 0) await sleep(wait);
      await post(payload);
      if (payload.hook_event_name === 'Stop') console.log(`  [sim ${index + 1}] turn finished; session ends in a moment`);
    }
    console.log(`  [sim ${index + 1}] session ${sessionId.slice(0, 8)} ended`);
  };

  process.on('SIGINT', () => {
    stopped = true;
    console.log(`\n  Stopped. ${sent} simulated event(s) sent.`);
    process.exit(0);
  });

  console.log(`  Sending to ${base} (speed x${opts.speed}, ${opts.sessions} session(s)${opts.loop ? ', looping' : ''})`);
  console.log(`  Open ${base}/#/office to watch. Press Ctrl+C to stop.\n`);

  let round = 0;
  do {
    round += 1;
    if (opts.loop) console.log(`  -- round ${round} --`);
    await Promise.all(Array.from({ length: opts.sessions }, (_, i) => runSession(i, i * 3500)));
  } while (opts.loop && !stopped);

  console.log(`\n  Done. ${sent} simulated event(s) sent.`);
}

const invokedDirectly = process.argv[1] && /simulate-events\.mjs$/.test(process.argv[1].replace(/\\/g, '/'));
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`  Simulator failed: ${err?.message ?? err}`);
    process.exit(1);
  });
}
