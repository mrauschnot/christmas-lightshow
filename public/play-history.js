const el = id => document.getElementById(`history-${id}`);
let requestNumber = 0;
let next = null;
let until = null;
let songs = [];
const time = value => new Date(value).toLocaleString();
const cell = (row, value) => { const td = document.createElement('td'); td.textContent = value; row.append(td); return td; };
const songCell = (row, title, artist) => {
  const td = cell(row, title);
  if (artist) { const small = document.createElement('small'); small.textContent = artist; td.append(small); }
};
function requester(entry) {
  if (entry.source === 'guest') return 'Guest';
  if (entry.source === 'automatic') return 'Automatic shuffle';
  if (entry.source === 'user') return entry.user_email ? `${entry.user_email} (${entry.user_id})` : entry.user_id;
  return 'Other playback';
}
export async function loadPlayHistory(more = false) {
  const token = ++requestNumber;
  el('status').textContent = 'Loading play history…';
  el('more').disabled = true;
  if (!more) { until = null; next = null; el('results').hidden = true; }
  const params = new URLSearchParams({ period: el('period').value, song: el('song').value });
  if (more && next) {
    params.set('until', until);
    params.set('beforeTime', next.beforeTime);
    params.set('beforeId', next.beforeId);
  }
  try {
    const response = await fetch(`/api/play-history?${params}`);
    const data = await response.json();
    if (token !== requestNumber) return;
    if (!response.ok) throw new Error(data.error || 'Could not load play history.');
    until = data.until;
    next = data.next;
    if (!more) {
      el('total').textContent = data.total.toLocaleString();
      el('range').textContent = `${data.start ? time(data.start) : 'Beginning of history'} – ${time(data.until)}`;
      el('breakdown').replaceChildren();
      for (const song of data.songs) {
        const row = document.createElement('tr');
        const td = cell(row, '');
        const button = document.createElement('button'); button.type = 'button'; button.className = 'ghost';
        button.textContent = `${song.title}${song.artist ? ` — ${song.artist}` : ''}`;
        button.addEventListener('click', () => { el('song').value = song.showId; loadPlayHistory(); });
        td.append(button);
        for (const field of ['plays', 'guests', 'users', 'automatic', 'direct']) cell(row, song[field].toLocaleString());
        el('breakdown').append(row);
      }
      el('entries').replaceChildren();
      if (!el('song').value) {
        songs = data.songs;
        el('song').replaceChildren(new Option('All songs', ''));
        for (const song of songs) el('song').append(new Option(`${song.title} — ${song.artist}`, song.showId));
      }
    }
    for (const entry of data.entries) {
      const row = document.createElement('tr');
      cell(row, time(entry.played_at)); songCell(row, entry.title, entry.artist); cell(row, requester(entry));
      el('entries').append(row);
    }
    el('results').hidden = false;
    el('more').hidden = !next;
    el('status').textContent = data.total ? '' : 'No plays in this period.';
  } catch (error) {
    if (token === requestNumber) el('status').textContent = error.message;
  } finally { if (token === requestNumber) el('more').disabled = false; }
}
el('refresh').addEventListener('click', () => loadPlayHistory());
el('period').addEventListener('change', () => loadPlayHistory());
el('song').addEventListener('change', () => loadPlayHistory());
el('more').addEventListener('click', () => loadPlayHistory(true));
