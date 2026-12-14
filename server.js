
// Team Pulse: who is available, busy or away right now. Every open page updates the moment someone
// changes their status. Start it with "npm run dev", then open http://localhost:3000

const path = require('node:path');
const express = require('express');
const { createStore } = require('./store');

const app = express();
const PORT = process.env.PORT || 3000;

const STATUSES = ['available', 'busy', 'away'];
// The seed says how many minutes ago each person last changed their status; turn that into a time.
const SEED = require('./data/members.seed.json').map(({ minutesAgo, ...m }) => (
  { ...m, updatedAt: new Date(Date.now() - minutesAgo * 60000).toISOString() }));
const TEAMS = [...new Set(SEED.map((m) => m.team))];
const members = createStore(path.join(__dirname, 'data', 'members.json'), SEED);

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

const byName = (a, b) => a.name.localeCompare(b.name);

// ------------------------------------------------------------------ live updates (Server-Sent Events)
const clients = new Set();

// Send one message to every open page (done).
function broadcast(event, data) {
  const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(message);
}

// Every 25 seconds, send a comment line to every open page (done).
setInterval(() => {
  for (const res of clients) res.write(': still here\n\n');
}, 25000);

// GET /api/events
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');

  res.flushHeaders();

  res.write('retry: 3000\n\n');

  clients.add(res);

  req.on('close', () => {
    clients.delete(res);
  });
});

// ------------------------------------------------------------------ the API

// GET /api/members?status=busy&team=Design
app.get('/api/members', (req, res) => {
  let list = members.all();

  // TODO 1: filter by status and team.

  const { status, team } = req.query;

  // Validate status
  if (status && !STATUSES.includes(status)) {
    return res.status(400).json({
      error: `Invalid status. Allowed values: ${STATUSES.join(', ')}`
    });
  }

  // Validate team
  if (team && !TEAMS.includes(team)) {
    return res.status(400).json({
      error: `Invalid team. Allowed values: ${TEAMS.join(', ')}`
    });
  }

  // Apply status filter
  if (status) {
    list = list.filter((member) => member.status === status);
  }

  // Apply team filter
  if (team) {
    list = list.filter((member) => member.team === team);
  }

  // Return members in alphabetical order
  res.json(list.sort(byName));
});

// PATCH /api/members/:id/status

app.patch('/api/members/:id/status', (req, res) => {
  const { status } = req.body;
  const note = cleanText(req.body.note);

  // Validate status
  if (!STATUSES.includes(status)) {
    return res.status(400).json({
      error: `Invalid status. Allowed values: ${STATUSES.join(', ')}`
    });
  }

  // Validate note
  if (note.length > 80) {
    return res.status(400).json({
      error: 'Note must not exceed 80 characters.'
    });
  }

  // Find member
  const list = members.all();
  const member = list.find((m) => m.id === req.params.id);

  if (!member) {
    return res.status(404).json({
      error: 'Member not found.'
    });
  }

  // Update member details
  member.status = status;
  member.note = note;
  member.updatedAt = new Date().toISOString();

  // Save updated data
  members.save(list);

  // Notify all connected pages
  broadcast('status', member);

  // Send updated member
  res.json(member);
});


// GET /api/summary
app.get('/api/summary', (req, res) => {
  const list = members.all();

  const summary = {
    total: list.length,
    available: list.filter((m) => m.status === 'available').length,
    busy: list.filter((m) => m.status === 'busy').length,
    away: list.filter((m) => m.status === 'away').length,
    teams: TEAMS.map((team) => {
      const teamMembers = list.filter((m) => m.team === team);

      return {
        team,
        available: teamMembers.filter(
          (m) => m.status === 'available'
        ).length,
        total: teamMembers.length
      };
    })
  };

  res.json(summary);
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'There is no API route at this address.' });
});

app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server.' : err.message });
});

app.listen(PORT, () => {
  console.log(`Team Pulse is running at http://localhost:${PORT}`);
});
