// check-api.mjs: tests your API from the outside, the way a browser or a reviewer would.
//
//   node check-api.mjs                                   checks http://localhost:3000
//   node check-api.mjs https://your-app.onrender.com      checks your live app
//
// It needs Node.js 20 or newer and no packages. Each line says PASS or FAIL, and a FAIL says what
// came back instead. It sends real requests, so it adds test data (and removes it where your API
// lets it). You do not need to change this file.

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push(false);
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function needs(value, what) {
  if (value === undefined || value === null) throw new Error(`skipped: ${what} did not work, so this cannot be tested yet`);
  return value;
}

// Send one request. body: an object (sent as JSON), a string (sent as it is) or undefined.
async function call(method, path, body, headers = {}) {
  const options = { method, headers: { ...headers }, redirect: 'manual', signal: AbortSignal.timeout(20000) };
  if (body !== undefined) {
    options.headers['Content-Type'] = options.headers['Content-Type'] || 'application/json';
    options.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(BASE + path, options);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text, headers: res.headers };
}

function said(r) {
  const body = r.text.length > 160 ? `${r.text.slice(0, 160)}...` : r.text;
  return `answered ${r.status}${body ? `: ${body}` : ''}`;
}

async function reachable() {
  try {
    await fetch(`${BASE}/`, { signal: AbortSignal.timeout(90000) });
    return true;
  } catch {
    console.log(`Could not reach ${BASE}`);
    console.log('Start your server first (npm run dev in the starter folder), then run this again.');
    console.log('For a live app, check the address. A sleeping free server can take a minute to wake up.');
    return false;
  }
}

// ---------------------------------------------------------------- the checks for this task
const STATUSES = ['available', 'busy', 'away'];
const tag = `k${Math.random().toString(36).slice(2, 8)}`;
let team;                // the list as it was at the start
let target;              // the member the checker changes (and puts back at the end)
let changed;
let stream;

// Open GET /api/events and keep everything that arrives in stream.text. A live stream never ends,
// so call() cannot be used for it.
async function openStream() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let res;
  try {
    res = await fetch(`${BASE}/api/events`, { headers: { Accept: 'text/event-stream' }, signal: controller.signal });
  } catch {
    return { status: 0, type: '', text: 'no answer within 5 seconds: send the headers at once with res.flushHeaders()', close() {} };
  } finally {
    clearTimeout(timer);
  }
  const s = { status: res.status, type: res.headers.get('content-type') || '', text: '', close: () => controller.abort() };
  if (res.ok && s.type.includes('text/event-stream')) {
    (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of res.body) s.text += decoder.decode(chunk, { stream: true });
      } catch {
        // the checker closed the stream
      }
    })();
  } else {
    s.text = await res.text().catch(() => '');
    controller.abort();
  }
  return s;
}

async function waitFor(test, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return test();
}

async function run() {
  await check('The home page loads', async () => {
    const r = await call('GET', '/');
    expect(r.status === 200, `GET / ${said(r)}`);
    expect(/<html/i.test(r.text), 'GET / did not send an HTML page');
  });

  await check('GET /api/members answers with the team', async () => {
    const r = await call('GET', '/api/members');
    expect(r.status === 200 && Array.isArray(r.json), `GET /api/members ${said(r)}`);
    expect(r.json.length >= 10, `expected the whole team (14 people), got ${r.json.length}`);
    for (const m of r.json) {
      expect(typeof m.id === 'string' && typeof m.name === 'string' && typeof m.team === 'string',
        `every member needs id, name and team; check ${JSON.stringify(m).slice(0, 120)}`);
      expect(STATUSES.includes(m.status), `${m.name} has the status ${JSON.stringify(m.status)}`);
    }
    team = r.json;
    target = team.find((m) => m.status !== 'away') || team[0];
  });

  await check('GET /api/members?status=busy gives only busy people', async () => {
    needs(team, 'loading the team');
    const r = await call('GET', '/api/members?status=busy');
    expect(r.status === 200 && Array.isArray(r.json), `?status=busy ${said(r)}`);
    const busy = team.filter((m) => m.status === 'busy').length;
    expect(r.json.every((m) => m.status === 'busy') && r.json.length === busy,
      `expected ${busy} busy people, got ${r.json.length} people: ${[...new Set(r.json.map((m) => m.status))].join(', ')}`);
  });

  await check('GET /api/members?team=... gives only that team', async () => {
    needs(team, 'loading the team');
    const name = team[0].team;
    const r = await call('GET', `/api/members?team=${encodeURIComponent(name)}`);
    expect(r.status === 200 && Array.isArray(r.json), `?team=${name} ${said(r)}`);
    const size = team.filter((m) => m.team === name).length;
    expect(r.json.every((m) => m.team === name) && r.json.length === size, `expected the ${size} people in ${name}, got ${r.json.length}`);
  });

  await check('An unknown status or team in the filter is refused with 400', async () => {
    for (const query of ['status=sleeping', 'team=Nowhere']) {
      const r = await call('GET', `/api/members?${query}`);
      expect(r.status === 400, `?${query} ${said(r)}`);
    }
  });

  await check('PATCH /api/members/:id/status changes a status', async () => {
    needs(target, 'loading the team');
    const r = await call('PATCH', `/api/members/${encodeURIComponent(target.id)}/status`, { status: 'away', note: `Checker ${tag} here` });
    expect(r.status === 200, `PATCH /api/members/${target.id}/status ${said(r)}`);
    expect(r.json && r.json.id === target.id && r.json.status === 'away' && r.json.note === `Checker ${tag} here`,
      'the answer should be the member, with the new status and note');
    expect(r.json.updatedAt && Date.parse(r.json.updatedAt) > Date.parse(target.updatedAt || 0),
      'updatedAt should be set to the time of the change');
    changed = r.json;
  });

  await check('The change is saved', async () => {
    needs(changed, 'changing a status');
    const r = await call('GET', '/api/members');
    const m = r.json.find((x) => x.id === target.id);
    expect(m && m.status === 'away' && m.note === changed.note, 'GET /api/members does not show the new status and note');
  });

  await check('A status that is not available, busy or away is refused with 400', async () => {
    needs(target, 'loading the team');
    const r = await call('PATCH', `/api/members/${encodeURIComponent(target.id)}/status`, { status: 'sleeping' });
    expect(r.status === 400, `status "sleeping" ${said(r)}`);
  });

  await check('A note over 80 characters is refused with 400', async () => {
    needs(target, 'loading the team');
    const r = await call('PATCH', `/api/members/${encodeURIComponent(target.id)}/status`, { status: 'busy', note: 'x'.repeat(81) });
    expect(r.status === 400, `an 81-character note ${said(r)}`);
  });

  await check('Changing someone who does not exist answers 404', async () => {
    const r = await call('PATCH', '/api/members/nobody-here/status', { status: 'busy', note: '' });
    expect(r.status === 404, `PATCH /api/members/nobody-here/status ${said(r)}`);
  });

  await check('GET /api/summary counts everyone correctly', async () => {
    const r = await call('GET', '/api/summary');
    expect(r.status === 200 && r.json, `GET /api/summary ${said(r)}`);
    const list = (await call('GET', '/api/members')).json;
    for (const s of STATUSES) {
      const n = list.filter((m) => m.status === s).length;
      expect(r.json[s] === n, `${s} should be ${n}, got ${r.json[s]}`);
    }
    expect(r.json.total === list.length, `total should be ${list.length}, got ${r.json.total}`);
    expect(Array.isArray(r.json.teams) && r.json.teams.reduce((sum, t) => sum + t.total, 0) === list.length,
      'teams should list every team with its total, adding up to everyone');
  });

  await check('GET /api/events opens a live stream (text/event-stream)', async () => {
    stream = await openStream();
    expect(stream.status === 200, `GET /api/events ${stream.status ? `answered ${stream.status}` : 'did not answer'}${stream.text ? `: ${stream.text.slice(0, 120)}` : ''}`);
    expect(stream.type.includes('text/event-stream'), `Content-Type should be text/event-stream, got ${stream.type || 'nothing'}`);
  });

  await check('A status change reaches an open /api/events stream at once', async () => {
    needs(stream && stream.status === 200 && stream.type.includes('text/event-stream') ? stream : undefined, 'the live stream');
    needs(changed, 'changing a status');
    const from = stream.text.length;
    const r = await call('PATCH', `/api/members/${encodeURIComponent(target.id)}/status`, { status: 'busy', note: `Live ${tag}` });
    expect(r.status === 200, `PATCH ${said(r)}`);
    const arrived = await waitFor(() => stream.text.slice(from).includes(`Live ${tag}`), 3000);
    expect(arrived, 'no message about the change arrived on /api/events within 3 seconds');
    const block = stream.text.slice(from).split('\n\n').find((b) => b.includes(`Live ${tag}`)) || '';
    expect(/^event: status$/m.test(block), 'send the change as a named event: a line "event: status" before the data line');
    const data = block.split('\n').find((line) => line.startsWith('data: '));
    let member;
    try {
      member = JSON.parse(data.slice(6));
    } catch {
      member = undefined;
    }
    expect(member && member.id === target.id && member.status === 'busy', 'the data line should be the changed member as JSON');
  });

  await check('An unknown API address answers 404 with JSON', async () => {
    const r = await call('GET', '/api/this-does-not-exist');
    expect(r.status === 404, `GET /api/this-does-not-exist ${said(r)}`);
    expect(r.json !== undefined, 'the 404 answer is not JSON');
  });

  // Put the changed member back as they were, and close the stream.
  if (changed) {
    await call('PATCH', `/api/members/${encodeURIComponent(target.id)}/status`, { status: target.status, note: target.note || '' });
  }
  if (stream) stream.close();
}

// ---------------------------------------------------------------- run them
if (await reachable()) {
  console.log(`Checking ${BASE}\n`);
  await run();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed} of ${results.length} checks passed.`);
  if (passed === results.length) {
    console.log('Your API does everything the checker tests. Now work through the test plan in the guide.');
  }
  process.exitCode = passed === results.length ? 0 : 1;
} else {
  process.exitCode = 2;
}
