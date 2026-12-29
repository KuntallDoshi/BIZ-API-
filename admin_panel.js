'use strict';

const apiBase = `${window.location.origin}/api/mobile`;
const chapterSelect = document.getElementById('chapterSelect');
const memberSelect = document.getElementById('memberSelect');
const adsList = document.getElementById('adsList');
const panelStatus = document.getElementById('panelStatus');
const uploadForm = document.getElementById('uploadForm');
const adOwnerSelect = document.getElementById('adOwner');
let currentMembers = [];

function showStatus(message, isError = false) {
  panelStatus.textContent = message;
  panelStatus.className = isError ? 'status status-error' : 'status';
}

async function requestJson(path, options) {
  const response = await fetch(`${apiBase}${path}`, options);
  let result;
  try {
    result = await response.json();
  } catch (_) {
    throw new Error(`HTTP ${response.status}: the API did not return JSON`);
  }
  if (!response.ok || result.success === false) {
    throw new Error(`HTTP ${response.status}: ${result.message || 'Request failed'}`);
  }
  return result;
}

function setOptions(select, firstLabel, options) {
  select.replaceChildren(new Option(firstLabel, ''));
  for (const option of options) {
    select.add(new Option(option.label, option.value));
  }
}

function applyAdOwnerMode() {
  const isBiztreez = adOwnerSelect.value === 'BIZTREEZ';
  const sponsorName = document.getElementById('sponsorName');
  const businessName = document.getElementById('businessName');
  const mediaFile = document.getElementById('mediaFile');

  document.getElementById('chapterGroup').hidden = isBiztreez;
  document.getElementById('memberGroup').hidden = isBiztreez;
  chapterSelect.disabled = isBiztreez;
  memberSelect.disabled = isBiztreez;
  sponsorName.readOnly = isBiztreez;
  businessName.readOnly = isBiztreez;
  sponsorName.required = !isBiztreez;
  businessName.required = !isBiztreez;

  if (isBiztreez) {
    chapterSelect.value = 'All';
    memberSelect.value = '';
    sponsorName.value = 'Biztreez';
    businessName.value = "Titan's League";
    mediaFile.accept = 'video/mp4,video/quicktime';
    document.getElementById('mediaLabel').textContent =
      '3. Upload Biztreez League Video (MP4 or MOV video only)';
  } else {
    if (sponsorName.value === 'Biztreez') sponsorName.value = '';
    if (businessName.value === "Titan's League") businessName.value = '';
    mediaFile.accept = 'image/*,video/mp4,video/quicktime';
    document.getElementById('mediaLabel').textContent =
      '3. Upload Media (Video max 15s or Image)';
  }
}

async function loadChapters() {
  setOptions(chapterSelect, 'Loading chapters...', []);
  try {
    const result = await requestJson('/admin/chapters?memberType=Offline');
    const chapters = result.data?.table;
    if (!Array.isArray(chapters)) throw new Error('Invalid chapters response');
    setOptions(chapterSelect, 'All chapters', [
      { label: 'All chapters', value: 'All' },
      ...chapters.map((chapter) => ({
        label: String(chapter.chapterName || chapter.ChapterName || ''),
        value: String(chapter.chapterName || chapter.ChapterName || ''),
      })).filter((chapter) => chapter.value),
    ]);
    chapterSelect.value = 'All';
  } catch (error) {
    setOptions(chapterSelect, `Chapters failed: ${error.message}`, [
      { label: 'Try all chapters', value: 'All' },
    ]);
    chapterSelect.value = 'All';
    showStatus(`Could not load chapters: ${error.message}`, true);
  }
  await loadMembers();
}

async function loadMembers() {
  currentMembers = [];
  if (adOwnerSelect.value !== 'BIZTREEZ') {
    document.getElementById('sponsorName').value = '';
    document.getElementById('businessName').value = '';
  }
  setOptions(memberSelect, 'Loading members...', []);
  try {
    const params = new URLSearchParams({
      chapter: chapterSelect.value || 'All',
      memberType: 'Offline',
    });
    const result = await requestJson(`/admin/members?${params}`);
    const members = result.data?.table;
    if (!Array.isArray(members)) throw new Error('Invalid members response');
    currentMembers = members;
    setOptions(memberSelect, members.length ? 'Select a member' : 'No members found',
      members.map((member) => ({
        label: `${member.memberName || ''} (${member.company || ''})`,
        value: String(member.memberId),
      })));
  } catch (error) {
    setOptions(memberSelect, `Members failed: ${error.message}`, []);
    showStatus(`Could not load members: ${error.message}`, true);
  }
}

function fillMemberDetails() {
  if (adOwnerSelect.value === 'BIZTREEZ') return;
  const member = currentMembers.find((item) => String(item.memberId) === memberSelect.value);
  document.getElementById('sponsorName').value = member?.memberName || '';
  document.getElementById('businessName').value = member?.company || '';
}

function mediaLinkFor(ad) {
  const raw = String(ad.MediaUrl || '').trim().replaceAll('\\', '/');
  if (!raw) return null;
  try {
    return new URL(raw, `${window.location.origin}/`).href;
  } catch (_) {
    return null;
  }
}

async function replaceMedia(adId, input, button) {
  if (!input.files.length) {
    showStatus('Choose a replacement image or video first.', true);
    return;
  }
  const body = new FormData();
  body.append('mediaFile', input.files[0]);
  button.disabled = true;
  try {
    await requestJson(`/admin/ads/${encodeURIComponent(adId)}/media`, {
      method: 'POST', body,
    });
    showStatus('Media replaced. The ad ID and past view count were kept.');
    await loadAds();
  } catch (error) {
    showStatus(`Media replacement failed: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

async function deleteAd(adId) {
  if (!window.confirm('Delete this ad?')) return;
  try {
    await requestJson(`/admin/ads/${encodeURIComponent(adId)}`, { method: 'DELETE' });
    showStatus('Ad deleted.');
    await loadAds();
  } catch (error) {
    showStatus(`Delete failed: ${error.message}`, true);
  }
}

function renderAd(ad) {
  const card = document.createElement('div');
  card.className = 'ad-card';
  const details = document.createElement('div');
  details.className = 'ad-details';
  const title = document.createElement('strong');
  const isBiztreezAd = String(ad.SponsorName || '').trim().toLowerCase() === 'biztreez';
  title.textContent = isBiztreezAd
    ? `Biztreez League Video (${ad.BusinessName || "Titan's League"})`
    : `${ad.SponsorName || 'Sponsor'} (${ad.BusinessName || ''})`;
  details.append(title, document.createElement('br'));
  const meta = document.createElement('small');
  meta.textContent = `Placement: ${ad.AdPlacement || 'SPLASH'} | Chapter: ${ad.ChapterName || 'All'} | Type: ${ad.MediaType || 'IMAGE'} | Views: ${ad.ViewsCount || 0}`;
  details.append(meta, document.createElement('br'));
  const mediaUrl = mediaLinkFor(ad);
  if (mediaUrl) {
    const link = document.createElement('a');
    link.href = mediaUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open media';
    details.append(link);
  }
  if (ad.mediaAvailable === false) {
    const warning = document.createElement('p');
    warning.className = 'media-warning';
    warning.textContent = 'Media file is missing on this server. Choose the original file to repair this ad.';
    details.append(warning);
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*,video/mp4,video/quicktime';
  const replaceButton = document.createElement('button');
  replaceButton.type = 'button';
  replaceButton.className = 'replace-btn';
  replaceButton.textContent = 'Replace media';
  replaceButton.addEventListener('click', () => replaceMedia(ad.AdID, input, replaceButton));
  details.append(input, replaceButton);
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'delete-btn';
  deleteButton.textContent = 'Delete';
  deleteButton.addEventListener('click', () => deleteAd(ad.AdID));
  card.append(details, deleteButton);
  return card;
}

async function loadAds() {
  adsList.textContent = 'Loading ads...';
  try {
    const result = await requestJson('/admin/ads');
    if (!Array.isArray(result.data)) throw new Error('Invalid ads response');
    adsList.replaceChildren();
    if (!result.data.length) {
      adsList.textContent = 'No ads found. Upload one using the form above.';
      return;
    }
    for (const ad of result.data) adsList.append(renderAd(ad));
  } catch (error) {
    adsList.textContent = `Could not load ads: ${error.message}`;
    showStatus(`Could not load ads: ${error.message}`, true);
  }
}

async function uploadAd(event) {
  event.preventDefault();
  const button = uploadForm.querySelector('button[type="submit"]');
  const isBiztreez = adOwnerSelect.value === 'BIZTREEZ';
  const body = new FormData();
  body.append('adPlacement', document.getElementById('adPlacement').value);
  body.append('adOwner', adOwnerSelect.value);
  body.append('chapterName', isBiztreez ? 'All' : chapterSelect.value);
  body.append('memberId', isBiztreez ? '' : memberSelect.value);
  body.append('sponsorName', isBiztreez ? 'Biztreez' : document.getElementById('sponsorName').value);
  body.append('businessName', isBiztreez ? "Titan's League" : document.getElementById('businessName').value);
  body.append('mediaFile', document.getElementById('mediaFile').files[0]);
  button.disabled = true;
  showStatus('Uploading ad...');
  try {
    await requestJson('/admin/ads/create', { method: 'POST', body });
    document.getElementById('mediaFile').value = '';
    showStatus('Ad uploaded successfully.');
    await loadAds();
  } catch (error) {
    showStatus(`Upload failed: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

chapterSelect.addEventListener('change', loadMembers);
memberSelect.addEventListener('change', fillMemberDetails);
adOwnerSelect.addEventListener('change', applyAdOwnerMode);
uploadForm.addEventListener('submit', uploadAd);
applyAdOwnerMode();
loadChapters();
loadAds();
