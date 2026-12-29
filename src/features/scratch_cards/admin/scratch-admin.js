const API = '/api/scratch-cards';
const $ = id => document.getElementById(id);
let adminKey = sessionStorage.getItem('leagueAdminKey') || '';
let offers = [];
let editingId = null;
let chapters = [];

async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: { ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      'x-league-admin-key': adminKey, ...(options.headers || {}) },
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.success)
    throw new Error(json.message || `Request failed (${response.status})`);
  return json.data;
}

function option(value, label, disabled = false) {
  const el = document.createElement('option');
  el.value = value; el.textContent = label; el.disabled = disabled;
  return el;
}
function message(text, error = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
}
function unlocked(value) {
  $('unlock').hidden = value;
  $('workspace').hidden = !value;
}

async function openPage(key) {
  adminKey = key.trim();
  await request('/admin/verify', { method: 'POST' });
  sessionStorage.setItem('leagueAdminKey', adminKey);
  unlocked(true);
  await Promise.all([loadChapters(), loadOffers()]);
}
async function loadChapters() {
  chapters = await request('/admin/chapters');
  $('chapter').replaceChildren(option('', 'Choose a chapter'));
  chapters.forEach(row => $('chapter').append(option(row.chapter, row.chapter)));
}
async function loadSponsors(selected = '') {
  const chapter = $('chapter').value;
  $('sponsor').replaceChildren(option('', chapter ? 'Loading sponsors…' : 'Choose a chapter first'));
  $('sponsor').disabled = !chapter;
  if (!chapter) return;
  const sponsors = await request(`/admin/sponsors?chapter=${encodeURIComponent(chapter)}`);
  if ($('chapter').value !== chapter) return;
  $('sponsor').replaceChildren(option('', sponsors.length ? 'Choose a sponsor' : 'No linked sponsors in this chapter'));
  for (const sponsor of sponsors) {
    const taken = offers.some(offer => Number(offer.sponsorMemberId) === Number(sponsor.memberId) && offer.id !== editingId);
    $('sponsor').append(option(sponsor.memberId,
      `${sponsor.name}${sponsor.businessName ? ` · ${sponsor.businessName}` : ''}${taken ? ' · offer already added' : ''}`, taken));
  }
  $('sponsor').value = String(selected || '');
}

function renderOffers() {
  $('offers').replaceChildren();
  $('count').textContent = `${offers.length} offer${offers.length === 1 ? '' : 's'}`;
  if (!offers.length) {
    const empty = document.createElement('div'); empty.className = 'empty';
    empty.textContent = 'No sponsor offers yet. Create the first one above.';
    $('offers').append(empty); return;
  }
  for (const offer of offers) {
    const card = document.createElement('article'); card.className = 'offer';
    const top = document.createElement('div'); top.className = 'offer-top';
    const eyebrow = document.createElement('span'); eyebrow.className = 'eyebrow'; eyebrow.textContent = offer.chapter;
    const status = document.createElement('span'); status.className = `pill${offer.isActive ? '' : ' off'}`;
    status.textContent = offer.isActive ? 'ACTIVE' : 'PAUSED'; top.append(eyebrow, status);
    const title = document.createElement('h3'); title.textContent = offer.title;
    const description = document.createElement('p'); description.textContent = offer.hasImage ? 'Image offer' : offer.description;
    const meta = document.createElement('div'); meta.className = 'meta';
    meta.textContent = `${offer.sponsorName} · Member #${offer.sponsorMemberId}`;
    const actions = document.createElement('div'); actions.className = 'offer-actions';
    const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Edit';
    edit.addEventListener('click', () => editOffer(offer));
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Delete'; remove.className = 'danger';
    remove.addEventListener('click', () => deleteOffer(offer));
    const demo = document.createElement('a'); demo.textContent = 'Scratch preview ↗';
    demo.href = `./demo.html?offer=${encodeURIComponent(offer.id)}`;
    actions.append(edit, remove, demo);
    card.append(top, title, description, meta, actions); $('offers').append(card);
  }
}
async function loadOffers() {
  offers = await request('/admin/offers');
  renderOffers();
  if ($('chapter').value) await loadSponsors($('sponsor').value);
}
async function editOffer(offer) {
  editingId = offer.id;
  $('formTitle').textContent = `Edit ${offer.sponsorName}'s offer`;
  $('save').textContent = 'Save changes ↗'; $('cancel').hidden = false;
  $('chapter').value = offer.chapter;
  await loadSponsors(offer.sponsorMemberId);
  $('title').value = offer.title;
  $('description').value = offer.description;
  $('offerImage').value = '';
  $('removeImage').checked = false;
  $('removeImageRow').hidden = !offer.hasImage;
  $('offerImageHint').textContent = offer.hasImage
    ? 'An image is saved. Choose a file to replace it on future cards.'
    : 'JPG or PNG, up to 3 MB.';
  $('active').checked = Boolean(offer.isActive);
  $('offerForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function clearForm() {
  editingId = null; $('offerForm').reset();
  $('offerImageHint').textContent = 'JPG or PNG, up to 3 MB.';
  $('removeImageRow').hidden = true;
  $('formTitle').textContent = 'Create an offer';
  $('save').textContent = 'Create offer ↗'; $('cancel').hidden = true;
  $('sponsor').replaceChildren(option('', 'Choose a chapter first'));
  $('sponsor').disabled = true;
}
async function deleteOffer(offer) {
  if (!confirm(`Delete ${offer.sponsorName}'s offer? Already issued cards will remain with members.`)) return;
  try {
    await request(`/admin/offers/${offer.id}`, { method: 'DELETE' });
    if (editingId === offer.id) clearForm();
    await loadOffers(); message('Offer deleted. Previously issued cards remain valid.');
  } catch (error) { message(error.message, true); }
}

$('unlockForm').addEventListener('submit', async event => {
  event.preventDefault();
  try { await openPage($('key').value); }
  catch (error) { unlocked(false); message(error.message, true); }
});
$('lock').addEventListener('click', () => {
  sessionStorage.removeItem('leagueAdminKey'); adminKey = '';
  $('key').value = ''; unlocked(false); message('Page locked.');
});
$('chapter').addEventListener('change', () => loadSponsors().catch(error => message(error.message, true)));
$('cancel').addEventListener('click', clearForm);
$('offerForm').addEventListener('submit', async event => {
  event.preventDefault();
  const payload = {
    chapter: $('chapter').value,
    sponsorMemberId: Number($('sponsor').value),
    title: $('title').value.trim(),
    description: $('description').value,
    removeImage: $('removeImage').checked,
    isActive: $('active').checked,
  };
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) form.append(key, String(value));
  const image = $('offerImage').files[0];
  if (image) form.append('image', image);
  try {
    await request(editingId ? `/admin/offers/${editingId}` : '/admin/offers', {
      method: editingId ? 'PUT' : 'POST', body: form,
    });
    clearForm(); await loadOffers(); message('Sponsor offer saved.');
  } catch (error) { message(error.message, true); }
});

unlocked(false);
if (adminKey) openPage(adminKey).catch(error => {
  sessionStorage.removeItem('leagueAdminKey'); adminKey = '';
  unlocked(false); message(error.message, true);
});
