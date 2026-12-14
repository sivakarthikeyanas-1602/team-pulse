// Team Pulse in the browser: draws the team, lets you set your own status, and listens for changes.

const LABELS = { available: 'Available', busy: 'Busy', away: 'Away' };
const $ = (selector) => document.querySelector(selector);
const grid = $('#grid');
const meSelect = $('#me');
const note = $('#note');

let members = [];                              // the latest list from the server
const show = { status: 'all', team: 'all' };   // the filters on screen
let myId = localStorage.getItem('memberId') || '';

function say(text, isError = false) {
  $('#message').textContent = text;
  $('#message').classList.toggle('error', isError);
}

// "5 minutes ago", "2 hours ago", "yesterday" (done).
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function timeAgo(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 1440) return relative.format(-Math.round(minutes / 60), 'hour');
  return relative.format(-Math.round(minutes / 1440), 'day');
}

function initials(name) {
  return name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase();
}

// Load everyone (done).
async function loadMembers() {
  try {
    const res = await fetch('/api/members');
    if (!res.ok) throw new Error(String(res.status));
    members = await res.json();
    render();
  } catch {
    say('Could not load the team. Is the server running?', true);
  }
}

// Load the counts for the tiles and the team list (done). Shows "-" until TODO 3 works.
async function loadSummary() {
  try {
    const res = await fetch('/api/summary');
    if (!res.ok) throw new Error(String(res.status));
    const summary = await res.json();
    for (const status of Object.keys(LABELS)) $(`#count-${status}`).textContent = summary[status];
    const teamSelect = $('#team');
    const chosen = teamSelect.value;
    teamSelect.replaceChildren(new Option('All teams', 'all'), ...summary.teams.map((t) =>
      new Option(`${t.team} (${t.available} of ${t.total} available)`, t.team)));
    teamSelect.value = chosen;
  } catch {
    for (const status of Object.keys(LABELS)) $(`#count-${status}`).textContent = '-';
  }
}

// Draw the "Your status" panel and the cards (done).
function render() {
  if (meSelect.options.length === 1) {
    meSelect.append(...members.map((m) => new Option(m.name, m.id)));
    meSelect.value = myId;
  }
  const mine = members.find((m) => m.id === myId);
  for (const button of document.querySelectorAll('.toggle')) {
    button.setAttribute('aria-pressed', String(Boolean(mine) && mine.status === button.dataset.status));
    button.disabled = !mine;
  }
  note.disabled = !mine;

  const visible = members.filter((m) =>
    (show.status === 'all' || m.status === show.status) && (show.team === 'all' || m.team === show.team));
  $('#empty').hidden = visible.length > 0;
  grid.replaceChildren(...visible.map((m) => {
    const li = document.createElement('li');
    li.className = `card ${m.status}${m.id === myId ? ' mine' : ''}`;
    const avatar = document.createElement('span');
    avatar.className = `avatar team-${m.team.toLowerCase()}`;
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = initials(m.name);
    const who = document.createElement('div');
    who.className = 'who';
    const name = document.createElement('h3');
    name.textContent = m.name;
    const role = document.createElement('p');
    role.className = 'role';
    role.textContent = m.role;
    who.append(name, role);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = LABELS[m.status];
    const teamName = document.createElement('span');
    teamName.className = 'team-name';
    teamName.textContent = m.team;
    meta.append(badge, teamName);
    const text = document.createElement('p');
    text.className = 'note';
    text.textContent = m.note;
    const when = document.createElement('p');
    when.className = 'when';
    when.textContent = `Updated ${timeAgo(m.updatedAt)}`;
    li.append(avatar, who, meta, text, when);
    return li;
  }));
}

// Put one changed member into the list and redraw (done). Used by TODO 5 and TODO 6.
function upsert(member) {
  const i = members.findIndex((m) => m.id === member.id);
  if (i === -1) members.push(member); else members[i] = member;
  render();
  loadSummary();
}

// The live indicator in the corner: 'live', 'reconnecting' or 'off' (done).
function setLive(state) {
  $('#live').dataset.state = state;
  $('#live-text').textContent = { live: 'Live', reconnecting: 'Reconnecting...', off: 'Not live yet' }[state];
}

// TODO 5: change your own status.
//   PATCH /api/members/<myId>/status with { status, note: note.value } as JSON.
//   200: upsert() the member from the answer and say('Status updated.').
//   400 or 404: say() the server's error, with true as the second argument (shown in red).
//   No connection: say('Could not reach the server. Please try again.', true).
async function updateMyStatus(status) {
  if (!myId) {
    say('Please select your name first.', true);
    return;
  }

  try {
    const res = await fetch(`/api/members/${myId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        status,
        note: note.value
      })
    });

    const data = await res.json();

    if (!res.ok) {
      say(data.error || 'Could not update your status.', true);
      return;
    }

    upsert(data);
    say('Status updated.');
  } catch {
    say('Could not reach the server. Please try again.', true);
  }
}

// TODO 6: listen for changes as they happen.
//   const source = new EventSource('/api/events');
//   On 'open': setLive('live'), then loadMembers() and loadSummary() to catch up on anything missed.
//   On 'status': JSON.parse(event.data) and upsert() it.
//   On 'error': setLive('reconnecting'). EventSource reconnects by itself; do not close it.
function connectLive() {
  const source = new EventSource('/api/events');

  source.addEventListener('open', () => {
    setLive('live');
    loadMembers();
    loadSummary();
  });

  source.addEventListener('status', (event) => {
    const member = JSON.parse(event.data);
    upsert(member);
  });

  source.addEventListener('error', () => {
    setLive('reconnecting');
  });
}

// Wire up the controls (done).
meSelect.addEventListener('change', () => {
  myId = meSelect.value;
  localStorage.setItem('memberId', myId);
  const mine = members.find((m) => m.id === myId);
  note.value = mine ? mine.note : '';
  note.dispatchEvent(new Event('input'));
  say('');
  render();
});
for (const button of document.querySelectorAll('.toggle')) {
  button.addEventListener('click', () => updateMyStatus(button.dataset.status));
}
note.addEventListener('input', () => {
  $('#note-count').textContent = `${note.value.length} / 80`;
});
note.addEventListener('keydown', (event) => {
  const mine = members.find((m) => m.id === myId);
  if (event.key === 'Enter' && mine) updateMyStatus(mine.status);    // Enter saves the note
});
for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    show.status = chip.dataset.show;
    for (const c of document.querySelectorAll('.chip')) c.setAttribute('aria-pressed', String(c === chip));
    render();
  });
}
$('#team').addEventListener('change', (event) => {
  show.team = event.target.value;
  render();
});

setInterval(render, 30000);                    // keep "Updated 5 min ago" current
loadMembers().then(() => {
  const mine = members.find((m) => m.id === myId);
  if (mine) note.value = mine.note;
  note.dispatchEvent(new Event('input'));
});
loadSummary();
connectLive();
