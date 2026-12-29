const API = '/api/league';
const $ = id => document.getElementById(id);
const roleLabels = {
  Captain: 'Group captains', Platinum: 'Platinum sponsor',
  Gold: 'Gold sponsors', Silver: 'Silver sponsors',
};
const roles = Object.keys(roleLabels);
const roleRanges = {
  Captain: { base: 1.25, max: 2 }, Silver: { base: 1.5, max: 2 },
  Gold: { base: 2, max: 3 }, Platinum: { base: 3, max: 5 },
};
let adminKey = sessionStorage.getItem('leagueAdminKey') || '';
let roster = [];
let editingId = null;
let offers = [];
let teams = [];
let selectedTeamMembers = new Map();
let teamCandidates = [];
let editingTeamId = null;
let editingOfferId = null;
let messageTimer;

async function api(path, options = {}, base = API) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      'x-league-admin-key': adminKey,
      ...(options.headers || {}),
    },
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.success) throw new Error(json.message || `Request failed (${response.status})`);
  return json.data;
}

function notice(message, error = false) {
  clearTimeout(messageTimer);
  $('message').textContent = message;
  $('message').classList.toggle('error', error);
  messageTimer = setTimeout(() => { $('message').textContent = ''; }, 7000);
}

function option(value, label) {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

function setUnlocked(unlocked) {
  $('unlockPanel').hidden = unlocked;
  $('studio').hidden = !unlocked;
  $('lockButton').hidden = !unlocked;
}

async function unlock(key) {
  adminKey = key.trim();
  await api('/admin/verify', { method: 'POST' });
  sessionStorage.setItem('leagueAdminKey', adminKey);
  setUnlocked(true);
  if (!$('card-history').hidden) void loadHistory();
  await Promise.all([loadRules(), loadChapters(), loadRoster(), loadTeams(), loadTeamCandidates(), loadOfferChapters(), loadOffers(), loadCaptainDay()]);
}

let captainDayRequest = 0;
let captainDaySaved = false;
function updateCaptainDayCount() {
  const checked = $('captainDayMembers').querySelectorAll('input:checked').length;
  const total = $('captainDayMembers').querySelectorAll('input').length;
  $('captainDayStatus').textContent = `${checked} of ${total} captains selected · ${captainDaySaved ? 'Saved selection' : 'Suggested selection, save to activate'}`;
}
async function loadCaptainDay(date = '') {
  const request = ++captainDayRequest;
  $('saveCaptainDay').disabled = true;
  $('captainDayStatus').textContent = 'Loading captains…';
  try {
    const data = await api('/admin/captain-day' + (date ? `?date=${encodeURIComponent(date)}` : ''));
    if (request !== captainDayRequest) return;
    $('captainDayDate').value = data.date;
    $('captainDayDate').min = data.today > data.startDate ? data.today : data.startDate;
    $('captainDayDate').max = data.endDate;
    captainDaySaved = data.members.some(member => member.selected);
    const list = $('captainDayMembers');
    list.replaceChildren();
    for (const member of data.members) {
      const label = document.createElement('label'); label.className = 'team-candidate';
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox';
      checkbox.value = member.memberId;
      checkbox.checked = captainDaySaved ? member.selected : data.members.length === 10 || member.isCurrent;
      checkbox.addEventListener('change', updateCaptainDayCount);
      const details = document.createElement('span');
      const name = document.createElement('strong'); name.textContent = member.name;
      const sub = document.createElement('small');
      sub.textContent = `${member.chapter || 'Chapter'} · #${member.memberId} · ${member.isCurrent ? 'Current captain' : 'Former captain'}`;
      details.append(name, sub); label.append(checkbox, details); list.append(label);
    }
    updateCaptainDayCount();
    $('saveCaptainDay').disabled = data.date < $('captainDayDate').min || data.date > data.endDate;
  } catch (error) {
    if (request === captainDayRequest) $('captainDayStatus').textContent = error.message;
  }
}
$('captainDayDate').addEventListener('change', () => {
  if ($('captainDayDate').value) void loadCaptainDay($('captainDayDate').value);
});
for (const [id, checked] of [['selectCaptainDay', true], ['clearCaptainDay', false]])
  $(id).addEventListener('click', () => {
    $('captainDayMembers').querySelectorAll('input').forEach(input => { input.checked = checked; });
    updateCaptainDayCount();
  });
$('captainDayForm').addEventListener('submit', async event => {
  event.preventDefault();
  const date = $('captainDayDate').value;
  const memberIds = [...$('captainDayMembers').querySelectorAll('input:checked')].map(input => Number(input.value));
  $('saveCaptainDay').disabled = true;
  try {
    await api('/admin/captain-day', { method: 'PUT', body: JSON.stringify({ date, memberIds }) });
    await loadCaptainDay(date);
    notice(`Captain day saved for ${date}: ${memberIds.length} members at 2×.`);
  } catch (error) { notice(error.message, true); $('saveCaptainDay').disabled = false; }
});

function addBand(band = { min: '', max: '', points: '' }) {
  const row = document.createElement('div');
  row.className = 'band-row';
  const fields = [
    ['From ₹', 'min', band.min],
    ['To ₹ · blank = above', 'max', band.max ?? ''],
    ['Points', 'points', band.points],
  ];
  for (const [caption, name, value] of fields) {
    const label = document.createElement('label');
    label.textContent = caption;
    const input = document.createElement('input');
    input.type = 'number'; input.min = '0'; input.step = '1';
    input.value = value; input.dataset.field = name;
    input.required = name !== 'max';
    label.append(input); row.append(label);
  }
  const remove = document.createElement('button');
  remove.type = 'button'; remove.textContent = '×';
  remove.setAttribute('aria-label', 'Remove band');
  remove.addEventListener('click', () => row.remove());
  row.append(remove);
  $('bands').append(row);
}

async function loadRules() {
  const rules = await api('/admin/rules');
  $('startDate').value = rules.startDate;
  $('endDate').value = rules.endDate || '';
  $('bands').replaceChildren();
  rules.businessBands.forEach(addBand);
}

function rulesPayload() {
  return {
    startDate: $('startDate').value,
    endDate: $('endDate').value,
    businessBands: [...$('bands').children].map(row => ({
      min: Number(row.querySelector('[data-field="min"]').value),
      max: row.querySelector('[data-field="max"]').value === ''
        ? null : Number(row.querySelector('[data-field="max"]').value),
      points: Number(row.querySelector('[data-field="points"]').value),
    })),
  };
}

async function loadChapters() {
  const chapters = await api('/admin/chapters');
  $('chapter').replaceChildren(option('', 'Choose a chapter'));
  for (const item of chapters) {
    $('chapter').append(option(item.chapter, item.chapter));
  }
}

async function loadMembers(selectedId = '') {
  const chapter = $('chapter').value;
  $('member').replaceChildren(option('', chapter ? 'Loading members…' : 'Choose a chapter first'));
  $('member').disabled = !chapter;
  if (!chapter) return;
  const members = await api(`/admin/members?chapter=${encodeURIComponent(chapter)}`);
  if ($('chapter').value !== chapter) return;
  $('member').replaceChildren(option('', members.length ? 'Choose a member' : 'No active members in this chapter'));
  for (const member of members)
    $('member').append(option(member.memberId, `${member.name}${member.businessName ? ` · ${member.businessName}` : ''}`));
  $('member').value = String(selectedId || '');
}

async function loadRoster() {
  roster = await api('/admin/roster');
  const selectedCaptain = $('teamCaptain').value;
  $('teamCaptain').replaceChildren(option('', 'Choose a linked captain'));
  for (const captain of roster.filter(item => item.role === 'Captain' && item.memberId))
    $('teamCaptain').append(option(captain.memberId, `${captain.name} · ${captain.chapter || 'Chapter'}`));
  $('teamCaptain').value = selectedCaptain;
  const container = $('roster');
  container.replaceChildren();
  for (const role of roles) {
    const group = document.createElement('section');
    group.className = `roster-group role-${role.toLowerCase().replaceAll(' ', '-')}`;
    const heading = document.createElement('h3');
    const dot = document.createElement('span'); dot.className = 'role-dot';
    heading.append(dot, document.createTextNode(roleLabels[role]));
    group.append(heading);
    const entries = roster.filter(item => item.role === role);
    if (!entries.length) {
      const empty = document.createElement('p'); empty.className = 'empty';
      empty.textContent = 'No members in this role yet.'; group.append(empty);
    }
    for (const item of entries) {
      const row = document.createElement('div'); row.className = 'roster-row';
      const avatar = document.createElement('span'); avatar.className = 'roster-avatar';
      avatar.textContent = item.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase();
      const details = document.createElement('div'); details.className = 'roster-details';
      const name = document.createElement('strong'); name.textContent = item.name;
      const sub = document.createElement('small');
      sub.textContent = `${item.chapter || 'Chapter not selected'} · ${item.memberId ? `Member #${item.memberId}` : 'Needs member link'} · ${Number(item.baseMultiplier || roleRanges[role].base)}× regular${item.boostDate ? ` · ${Number(item.boostMultiplier)}× on ${item.boostDate}` : ''}`;
      if (!item.memberId) sub.className = 'unlinked';
      details.append(name, sub);
      const actions = document.createElement('div'); actions.className = 'row-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Edit';
      edit.addEventListener('click', () => editPerson(item));
      const boost = document.createElement('button'); boost.type = 'button'; boost.textContent = 'Edit multiplier';
      boost.addEventListener('click', () => editPerson(item, true));
      const del = document.createElement('button'); del.type = 'button'; del.className = 'danger'; del.textContent = 'Delete';
      del.addEventListener('click', () => deletePerson(item));
      actions.append(edit, boost, del); row.append(avatar, details, actions); group.append(row);
    }
    container.append(group);
  }
}

function teamMemberTable(members, captainId, editable = false) {
  const table = document.createElement('table'); table.className = 'team-members-table';
  const head = document.createElement('thead');
  const header = document.createElement('tr');
  for (const text of ['#', 'Member', 'Chapter', 'Role', ...(editable ? [''] : [])]) {
    const cell = document.createElement('th'); cell.textContent = text; header.append(cell);
  }
  head.append(header); table.append(head);
  const body = document.createElement('tbody');
  members.forEach((member, index) => {
    const row = document.createElement('tr');
    const isCaptain = Number(member.memberId) === Number(captainId);
    for (const text of [String(index + 1), member.name || 'Member', member.chapter || '—', isCaptain ? 'Captain' : 'Member']) {
      const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
    }
    if (editable) {
      const cell = document.createElement('td');
      if (!isCaptain) {
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'team-remove';
        remove.textContent = 'Remove'; remove.setAttribute('aria-label', `Remove ${member.name} from team`);
        remove.addEventListener('click', () => {
          selectedTeamMembers.delete(Number(member.memberId));
          renderTeamSelected(); renderTeamCandidates();
        });
        cell.append(remove);
      }
      row.append(cell);
    }
    body.append(row);
  });
  table.append(body);
  const wrap = document.createElement('div'); wrap.className = 'team-table-wrap'; wrap.append(table);
  return wrap;
}

function renderTeamSelected() {
  const captainId = Number($('teamCaptain').value);
  const captain = teamCandidates.find(member => Number(member.memberId) === captainId) ||
    roster.find(member => member.role === 'Captain' && Number(member.memberId) === captainId);
  const members = [];
  if (captainId && captain) members.push(captain);
  for (const [id, member] of selectedTeamMembers) {
    if (id !== captainId) members.push(member);
  }
  $('teamSelectedCount').textContent = `${members.length} member${members.length === 1 ? '' : 's'}`;
  $('teamSelected').replaceChildren();
  if (members.length) $('teamSelected').append(teamMemberTable(members, captainId, true));
  else { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'Choose a captain and tick members below.'; $('teamSelected').append(empty); }
}

function renderTeamCandidates() {
  const search = $('teamSearch').value.trim().toLocaleLowerCase();
  const words = search.split(/\s+/).filter(Boolean);
  const captainId = Number($('teamCaptain').value);
  const matches = teamCandidates.filter(member => {
    const haystack = `${member.name || ''} ${member.chapter || ''} ${member.businessName || ''}`.toLocaleLowerCase();
    return words.every(word => haystack.includes(word));
  });
  $('teamCandidateCount').textContent = `Showing ${matches.length} of ${teamCandidates.length} active members. Tick to add to this team.`;
  $('teamCandidates').replaceChildren();
  if (!matches.length) {
    const empty = document.createElement('p'); empty.className = 'empty';
    empty.textContent = teamCandidates.length ? 'No members match this search.' : 'No active members are available.';
    $('teamCandidates').append(empty);
  }
  for (const member of matches) {
    const id = Number(member.memberId);
    const isCaptain = id === captainId;
    const assignedElsewhere = member.teamId != null && Number(member.teamId) !== editingTeamId;
    const label = document.createElement('label'); label.className = 'team-candidate';
    if (assignedElsewhere) label.classList.add('unavailable');
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox';
    checkbox.checked = isCaptain || selectedTeamMembers.has(id);
    checkbox.disabled = isCaptain || assignedElsewhere;
    checkbox.setAttribute('aria-label', `Add ${member.name} to team`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedTeamMembers.set(id, member);
      else selectedTeamMembers.delete(id);
      renderTeamSelected();
    });
    const details = document.createElement('span');
    const name = document.createElement('strong'); name.textContent = member.name;
    const sub = document.createElement('small');
    sub.textContent = `${member.chapter || 'No chapter'}${member.businessName ? ` · ${member.businessName}` : ''}${isCaptain ? ' · Captain' : assignedElsewhere ? ` · Already in ${member.teamName || 'another team'}` : ''}`;
    details.append(name, sub); label.append(checkbox, details); $('teamCandidates').append(label);
  }
}

async function loadTeamCandidates() {
  $('teamCandidateCount').textContent = 'Loading all active members…';
  try {
    teamCandidates = await api('/admin/team-candidates');
    renderTeamCandidates(); renderTeamSelected();
  } catch (error) {
    $('teamCandidateCount').textContent = `Could not load members: ${error.message}`;
    notice(error.message, true);
  }
}

function mergeMemberCount(team) {
  const captainListed = team.members.some(member =>
    Number(member.memberId) === Number(team.captainMemberId));
  return team.members.length + (captainListed ? 0 : 1);
}

function updateTeamMergeSummary() {
  const destinationId = Number($('mergeDestination').value);
  const sourceId = Number($('mergeSource').value);
  const destination = teams.find(team => Number(team.id) === destinationId);
  const source = teams.find(team => Number(team.id) === sourceId);
  const valid = destination && source && destinationId !== sourceId;
  $('mergeTeamsButton').disabled = !valid;
  $('mergeSummary').textContent = valid
    ? `${source.name} (${mergeMemberCount(source)} members) will merge into ${destination.name}. Its captain will become a regular member; saved points will stay unchanged.`
    : 'Choose two different active teams.';
}

function renderTeamMergeOptions() {
  for (const [id, label] of [
    ['mergeDestination', 'Choose destination team'],
    ['mergeSource', 'Choose source team'],
  ]) {
    const select = $(id);
    const previous = select.value;
    select.replaceChildren(option('', label));
    for (const team of teams) {
      select.append(option(String(team.id),
        `${team.name} | Captain: ${team.captainName || 'Unknown'} | ${team.members.length} members`));
    }
    select.value = teams.some(team => String(team.id) === previous) ? previous : '';
    select.disabled = teams.length < 2;
  }
  updateTeamMergeSummary();
}

async function loadTeams() {
  teams = await api('/admin/teams');
  $('teams').replaceChildren();
  $('teamCount').textContent = `${teams.length} team${teams.length === 1 ? '' : 's'}`;
  renderTeamMergeOptions();
  if (!teams.length) {
    const empty = document.createElement('p'); empty.className = 'empty';
    empty.textContent = 'No teams yet. Create the first team above.'; $('teams').append(empty);
  }
  for (const [index, team] of teams.entries()) {
    const row = document.createElement('article'); row.className = 'card team-card';
    const details = document.createElement('div'); details.className = 'team-details';
    const title = document.createElement('h3'); title.textContent = `${index + 1}. ${team.name}`;
    const subtitle = document.createElement('p'); subtitle.textContent = `Captain: ${team.captainName || 'Unknown'} · ${team.members.length} members`;
    const orderedMembers = [...team.members].sort((a, b) =>
      Number(Number(b.memberId) === Number(team.captainMemberId)) -
      Number(Number(a.memberId) === Number(team.captainMemberId)));
    details.append(title, subtitle, teamMemberTable(orderedMembers, team.captainMemberId));
    const actions = document.createElement('div'); actions.className = 'row-actions';
    const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
      editingTeamId = Number(team.id); $('teamName').value = team.name;
      $('teamCaptain').value = String(team.captainMemberId);
      selectedTeamMembers = new Map(team.members
        .filter(member => Number(member.memberId) !== Number(team.captainMemberId))
        .map(member => [Number(member.memberId), member]));
      $('teamFormTitle').textContent = `Edit ${team.name}`; $('saveTeam').textContent = 'Save team ↗';
      $('cancelTeamEdit').hidden = false; renderTeamSelected(); renderTeamCandidates();
      $('teamForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const del = document.createElement('button'); del.type = 'button'; del.className = 'danger'; del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      if (!confirm(`Delete ${team.name}?`)) return;
      try { await api(`/admin/teams/${team.id}`, { method: 'DELETE' }); clearTeamForm(); await loadTeams(); await loadTeamCandidates(); notice('Team deleted.'); }
      catch (error) { notice(error.message, true); }
    });
    actions.append(edit, del); row.append(details, actions); $('teams').append(row);
  }
}

function clearTeamForm() {
  editingTeamId = null; selectedTeamMembers = new Map();
  $('teamForm').reset(); $('teamFormTitle').textContent = 'Create a team';
  $('saveTeam').textContent = 'Create team ↗'; $('cancelTeamEdit').hidden = true;
  $('teamSearch').value = ''; renderTeamCandidates(); renderTeamSelected();
}

$('teamSearch').addEventListener('input', renderTeamCandidates);
$('teamCaptain').addEventListener('change', () => { renderTeamCandidates(); renderTeamSelected(); });
$('cancelTeamEdit').addEventListener('click', clearTeamForm);
$('teamForm').addEventListener('submit', async event => {
  event.preventDefault();
  const data = { name: $('teamName').value.trim(),
    captainMemberId: Number($('teamCaptain').value), memberIds: [...selectedTeamMembers.keys()] };
  try {
    await api(editingTeamId ? `/admin/teams/${editingTeamId}` : '/admin/teams', {
      method: editingTeamId ? 'PUT' : 'POST', body: JSON.stringify(data),
    });
    clearTeamForm(); await loadTeams(); await loadTeamCandidates(); notice('Team saved. Future O2O approvals use this team.');
  } catch (error) { notice(error.message, true); }
});

$('mergeDestination').addEventListener('change', updateTeamMergeSummary);
$('mergeSource').addEventListener('change', updateTeamMergeSummary);
$('teamMergeForm').addEventListener('submit', async event => {
  event.preventDefault();
  const destinationId = Number($('mergeDestination').value);
  const sourceId = Number($('mergeSource').value);
  const destination = teams.find(team => Number(team.id) === destinationId);
  const source = teams.find(team => Number(team.id) === sourceId);
  if (!destination || !source || destinationId === sourceId) {
    updateTeamMergeSummary();
    return;
  }
  const confirmed = window.confirm(
    `Merge "${source.name}" into "${destination.name}"? This moves ${mergeMemberCount(source)} listed members, makes ${source.captainName || 'the source captain'} a regular member, and retires the source team. Saved points will not change.`);
  if (!confirmed) return;

  const button = $('mergeTeamsButton');
  button.disabled = true;
  button.textContent = 'Merging teams...';
  try {
    const result = await api('/admin/teams/merge', {
      method: 'POST',
      body: JSON.stringify({ destinationTeamId: destinationId, sourceTeamId: sourceId }),
    });
    $('teamMergeForm').reset();
    notice(`Merged ${result.movedMemberCount} members from ${source.name} into ${destination.name}. Future O2O scoring uses the destination team.`);
    try {
      await Promise.all([loadTeams(), loadTeamCandidates()]);
    } catch (refreshError) {
      notice(`Merge completed. Refresh the team list: ${refreshError.message}`, true);
    }
  } catch (error) {
    notice(error.message, true);
  } finally {
    button.textContent = 'Merge and retire source';
    updateTeamMergeSummary();
  }
});

async function editPerson(item, focusMultiplier = false) {
  editingId = item.id;
  $('rosterFormTitle').textContent = `Edit ${item.name}`;
  $('savePerson').innerHTML = 'Save changes <span>↗</span>';
  $('cancelEdit').hidden = false;
  $('role').value = item.role;
  updateMultiplierRange(false);
  $('baseMultiplier').value = item.baseMultiplier ?? roleRanges[item.role].base;
  $('boostDate').value = item.boostDate || '';
  $('boostMultiplier').value = item.boostMultiplier ?? '';
  $('chapter').value = item.chapter || '';
  await loadMembers(item.memberId);
  $('rosterForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (focusMultiplier) $('baseMultiplier').focus({ preventScroll: true });
}

function updateMultiplierRange(reset = true) {
  const range = roleRanges[$('role').value];
  $('baseMultiplier').min = range.base; $('baseMultiplier').max = range.max;
  $('boostMultiplier').min = range.base; $('boostMultiplier').max = range.max;
  $('multiplierHint').textContent = `${$('role').selectedOptions[0].text}: ${range.base}× to ${range.max}×. A one-day boost must be higher than the regular multiplier.`;
  if (reset) { $('baseMultiplier').value = range.base; $('boostDate').value = ''; $('boostMultiplier').value = ''; }
}

function clearPersonForm() {
  editingId = null;
  $('rosterForm').reset();
  updateMultiplierRange();
  $('rosterFormTitle').textContent = 'Add a person';
  $('savePerson').innerHTML = 'Add to league <span>↗</span>';
  $('cancelEdit').hidden = true;
  $('member').replaceChildren(option('', 'Choose a chapter first'));
  $('member').disabled = true;
}

async function deletePerson(item) {
  if (!window.confirm(`Remove ${item.name} from the ${item.role} list?`)) return;
  try {
    await api(`/admin/roster/${item.id}`, { method: 'DELETE' });
    if (editingId === item.id) clearPersonForm();
    await loadRoster();
    notice(`${item.name} removed from the league list.`);
  } catch (error) { notice(error.message, true); }
}

$('unlockForm').addEventListener('submit', async event => {
  event.preventDefault();
  try { await unlock($('adminKey').value); }
  catch (error) { setUnlocked(false); notice(error.message, true); }
});
$('lockButton').addEventListener('click', () => {
  sessionStorage.removeItem('leagueAdminKey'); adminKey = '';
  $('adminKey').value = ''; setUnlocked(false); notice('Studio locked.');
});
$('addBand').addEventListener('click', () => addBand());
$('rulesForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('/admin/rules', { method: 'PUT', body: JSON.stringify(rulesPayload()) });
    notice('Point structure saved. New approvals will use these rules.');
  } catch (error) { notice(error.message, true); }
});
$('chapter').addEventListener('change', async () => {
  try { await loadMembers(); } catch (error) { notice(error.message, true); }
});
$('role').addEventListener('change', () => updateMultiplierRange());
$('cancelEdit').addEventListener('click', clearPersonForm);
$('rosterForm').addEventListener('submit', async event => {
  event.preventDefault();
  const data = {
    role: $('role').value,
    memberId: Number($('member').value),
    baseMultiplier: Number($('baseMultiplier').value),
    boostDate: $('boostDate').value || null,
    boostMultiplier: $('boostMultiplier').value ? Number($('boostMultiplier').value) : null,
  };
  try {
    await api(editingId ? `/admin/roster/${editingId}` : '/admin/roster', {
      method: editingId ? 'PUT' : 'POST', body: JSON.stringify(data),
    });
    clearPersonForm(); await loadRoster();
    notice('Captain and sponsor list saved.');
  } catch (error) { notice(error.message, true); }
});

function showTab(id) {
  for (const tab of document.querySelectorAll('[data-tab]')) {
    const selected = tab.dataset.tab === id;
    tab.setAttribute('aria-selected', String(selected));
    $(tab.dataset.tab).hidden = !selected;
  }
  if (id === 'card-history' && !$('studio').hidden && adminKey) void loadHistory();
  history.replaceState(null, '', `#${id}`);
}
for (const tab of document.querySelectorAll('[data-tab]'))
  tab.addEventListener('click', () => showTab(tab.dataset.tab));


const SCRATCH_API = '/api/scratch-cards';
const scratchApi = (path, options = {}) => api(path, options, SCRATCH_API);
async function loadOfferChapters() {
  const chapters = await scratchApi('/admin/chapters');
  $('offerChapter').replaceChildren(option('', 'Choose a chapter'));
  for (const item of chapters) $('offerChapter').append(option(item.chapter, item.chapter));
}
async function loadOfferSponsors(selected = '') {
  const chapter = $('offerChapter').value;
  $('offerSponsor').replaceChildren(option('', chapter ? 'Loading sponsors…' : 'Choose a chapter first'));
  $('offerSponsor').disabled = !chapter;
  if (!chapter) return;
  const sponsors = await scratchApi(`/admin/sponsors?chapter=${encodeURIComponent(chapter)}`);
  if ($('offerChapter').value !== chapter) return;
  $('offerSponsor').replaceChildren(option('', sponsors.length ? 'Choose a sponsor' : 'No linked sponsors here'));
  for (const sponsor of sponsors) {
    const taken = offers.some(item => Number(item.sponsorMemberId) === Number(sponsor.memberId) && item.id !== editingOfferId);
    const node = option(sponsor.memberId, `${sponsor.name}${sponsor.businessName ? ` · ${sponsor.businessName}` : ''}${taken ? ' · offer exists' : ''}`);
    node.disabled = taken;
    $('offerSponsor').append(node);
  }
  $('offerSponsor').value = String(selected || '');
}
function renderOffers() {
  $('offerCount').textContent = `${offers.length} offer${offers.length === 1 ? '' : 's'}`;
  $('offers').replaceChildren();
  if (!offers.length) {
    const empty = document.createElement('p'); empty.className = 'empty';
    empty.textContent = 'No sponsor offers yet. Add the first one above.';
    $('offers').append(empty); return;
  }
  for (const item of offers) {
    const card = document.createElement('article'); card.className = 'offer-card card';
    const top = document.createElement('div'); top.className = 'offer-top';
    const chapter = document.createElement('span'); chapter.className = 'eyebrow'; chapter.textContent = item.chapter;
    const status = document.createElement('span'); status.className = `offer-status${item.isActive ? '' : ' paused'}`;
    status.textContent = item.isActive ? 'ACTIVE' : 'PAUSED'; top.append(chapter, status);
    const title = document.createElement('h3'); title.textContent = item.title;
    const description = document.createElement('p'); description.textContent = item.hasImage ? 'Image offer' : item.description;
    const sponsor = document.createElement('small'); sponsor.textContent = `${item.sponsorName} · Member #${item.sponsorMemberId}`;
    const actions = document.createElement('div'); actions.className = 'row-actions';
    const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Edit';
    edit.addEventListener('click', () => editOffer(item));
    const del = document.createElement('button'); del.type = 'button'; del.className = 'danger'; del.textContent = 'Delete';
    del.addEventListener('click', () => deleteOffer(item));
    const preview = document.createElement('a'); preview.href = `/admin/scratch-cards/demo.html?offer=${encodeURIComponent(item.id)}`;
    preview.textContent = 'Preview ↗';
    actions.append(edit, del, preview); card.append(top, title, description, sponsor, actions); $('offers').append(card);
  }
}
async function loadOffers() {
  offers = await scratchApi('/admin/offers');
  renderOffers();
  if ($('offerChapter').value) await loadOfferSponsors($('offerSponsor').value);
}
async function editOffer(item) {
  editingOfferId = item.id;
  $('offerFormTitle').textContent = `Edit ${item.sponsorName}'s offer`;
  $('saveOffer').innerHTML = 'Save changes <span>↗</span>';
  $('cancelOfferEdit').hidden = false;
  $('offerChapter').value = item.chapter;
  await loadOfferSponsors(item.sponsorMemberId);
  $('offerTitle').value = item.title;
  $('offerDescription').value = item.description;
  $('offerImage').value = '';
  $('removeImage').checked = false;
  $('removeImageRow').hidden = !item.hasImage;
  $('offerImageHint').textContent = item.hasImage
    ? 'An image is saved. Choose a file to replace it on future cards.'
    : 'JPG or PNG, up to 3 MB.';
  $('offerActive').checked = Boolean(item.isActive);
  $('offerForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function clearOfferForm() {
  editingOfferId = null;
  $('offerForm').reset();
  $('offerImageHint').textContent = 'JPG or PNG, up to 3 MB.';
  $('removeImageRow').hidden = true;
  $('offerFormTitle').textContent = 'Create a sponsor offer';
  $('saveOffer').innerHTML = 'Create offer <span>↗</span>';
  $('cancelOfferEdit').hidden = true;
  $('offerSponsor').replaceChildren(option('', 'Choose a chapter first'));
  $('offerSponsor').disabled = true;
}
async function deleteOffer(item) {
  if (!confirm(`Delete ${item.sponsorName}'s offer? Issued cards remain with members.`)) return;
  try {
    await scratchApi(`/admin/offers/${item.id}`, { method: 'DELETE' });
    if (editingOfferId === item.id) clearOfferForm();
    await loadOffers(); notice('Offer deleted. Issued cards remain valid.');
  } catch (error) { notice(error.message, true); }
}
$('offerChapter').addEventListener('change', () => loadOfferSponsors().catch(error => notice(error.message, true)));
$('cancelOfferEdit').addEventListener('click', clearOfferForm);
$('offerForm').addEventListener('submit', async event => {
  event.preventDefault();
  const payload = {
    chapter: $('offerChapter').value,
    sponsorMemberId: Number($('offerSponsor').value),
    title: $('offerTitle').value.trim(),
    description: $('offerDescription').value,
    removeImage: $('removeImage').checked,
    isActive: $('offerActive').checked,
  };
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) form.append(key, String(value));
  const image = $('offerImage').files[0];
  if (image) form.append('image', image);
  try {
    await scratchApi(editingOfferId ? `/admin/offers/${editingOfferId}` : '/admin/offers', {
      method: editingOfferId ? 'PUT' : 'POST', body: form,
    });
    clearOfferForm(); await loadOffers(); notice('Sponsor offer saved.');
  } catch (error) { notice(error.message, true); }
});

let historyCursor = null;
let historyRequest = 0;
let activeHistoryFilters = null;
const historyDate = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});
function readHistoryFilters() {
  return {
    status: $('historyStatus').value,
    member: $('historyMember').value.trim(),
    sponsor: $('historySponsor').value.trim(),
    from: $('historyFrom').value,
    to: $('historyTo').value,
  };
}
function historyFilterParams(filters = activeHistoryFilters || readHistoryFilters()) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters))
    if (value) params.set(key, value);
  return params;
}
async function loadHistory(append = false) {
  const request = ++historyRequest;
  const more = $('moreHistory');
  more.disabled = true;
  if (!append) {
    $('historyRows').replaceChildren();
    $('historyCounts').textContent = 'Loading card history…';
    more.hidden = true;
  }
  try {
    const params = historyFilterParams();
    if (append && historyCursor) params.set('before', historyCursor);
    const path = `/admin/history?${params}`;
    const data = await scratchApi(path);
    if (request !== historyRequest || !adminKey) return;
    const issued = Number(data.issued || 0);
    const claimed = Number(data.claimed || 0);
    $('historyCounts').textContent = `${issued} matching cards · ${claimed} claimed · ${issued - claimed} unclaimed`;
    for (const card of data.cards) {
      const row = document.createElement('tr');
      for (const value of [historyDate.format(new Date(card.issuedAt)),
        `${card.memberName || 'Member'} (#${card.memberId})`,
        card.businessSponsorId
          ? `${card.businessSponsorName || 'Member'} (#${card.businessSponsorId}) · Business #${card.sourceBusinessId}`
          : `Business #${card.sourceBusinessId} · receiver unavailable`,
        `${card.sponsorName} (#${card.sponsorId})`, `${card.title} — ${card.description}`,
        card.status, card.claimedAt ? historyDate.format(new Date(card.claimedAt)) : 'Unclaimed']) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      $('historyRows').append(row);
    }
    historyCursor = data.next;
    more.hidden = !historyCursor;
  } catch (error) {
    if (request === historyRequest) $('historyCounts').textContent = error.message;
  } finally {
    if (request === historyRequest) more.disabled = false;
  }
}
$('historyFilters').addEventListener('submit', event => {
  event.preventDefault();
  activeHistoryFilters = readHistoryFilters();
  void loadHistory();
});
$('historyFilters').addEventListener('reset', () => {
  setTimeout(() => {
    activeHistoryFilters = readHistoryFilters();
    void loadHistory();
  }, 0);
});
$('refreshHistory').addEventListener('click', () => loadHistory());
$('moreHistory').addEventListener('click', () => loadHistory(true));
$('exportHistory').addEventListener('click', async () => {
  const button = $('exportHistory');
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'Preparing Excel file…';
  try {
    const response = await fetch(`${SCRATCH_API}/admin/history/export?${historyFilterParams(readHistoryFilters())}`, {
      headers: { 'x-league-admin-key': adminKey },
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.message || `Export failed (${response.status})`);
    }
    const file = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || 'scratch-card-history.csv';
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice('Filtered scratch card history exported. Open the CSV file in Excel.');
  } catch (error) {
    notice(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
});

setUnlocked(false);
showTab(['points', 'people', 'scratch', 'card-history'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'points');
updateMultiplierRange();
if (adminKey) unlock(adminKey).catch(error => {
  sessionStorage.removeItem('leagueAdminKey'); adminKey = '';
  setUnlocked(false); notice(error.message, true);
});
