const $ = id => document.getElementById(id);
const canvas = $('cover');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
let offers = [
  { title: 'Sample image offer', hasImage: true, sponsorName: 'Sample sponsor', chapter: 'DEMO CHAPTER' },
  { title: '20% off your next service', description: '1. Book your next visit.\n2. Show this card before paying.\n3. Get 20% off.', sponsorName: 'Sample sponsor', chapter: 'DEMO CHAPTER' },
];
let index = 0;
let drawing = false;
let revealed = false;
let revealRequest = 0;

function clearImage() {
  revealRequest++;
  $('offerImage').hidden = true;
  $('offerImage').removeAttribute('src');
  $('downloadImage').hidden = true;
  $('downloadImage').removeAttribute('href');
}

function drawCover() {
  clearImage();
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const gradient = ctx.createLinearGradient(0, 0, rect.width, rect.height);
  gradient.addColorStop(0, '#f7e6aa'); gradient.addColorStop(.48, '#bc8b38');
  gradient.addColorStop(1, '#f4d37c');
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = '#ffffff35';
  for (let i = 0; i < 12; i++) {
    ctx.beginPath(); ctx.arc((i * 73) % rect.width, (i * 101) % rect.height, 23 + i % 4 * 6, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#55400f'; ctx.textAlign = 'center';
  ctx.font = `800 ${Math.min(20, rect.width / 15)}px Arial`;
  ctx.fillText('✦  SCRATCH TO REVEAL  ✦', rect.width / 2, rect.height / 2);
  ctx.font = '600 12px Arial';
  ctx.fillText('TITAN’S LEAGUE REWARD', rect.width / 2, rect.height / 2 + 27);
  revealed = false; canvas.style.opacity = '1'; canvas.style.pointerEvents = 'auto';
  $('status').textContent = 'Drag across the golden surface to reveal your reward.';
}
function point(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function scratch(event) {
  if (!drawing || revealed) return;
  const p = point(event);
  ctx.lineTo(p.x, p.y);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.lineWidth = 42; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p.x, p.y);
}
async function reveal() {
  if (revealed) return;
  revealed = true; drawing = false;
  canvas.style.opacity = '0'; canvas.style.pointerEvents = 'none';
  $('status').textContent = 'Reward revealed! This is a visual preview only.';
  const offer = offers[index];
  if (!offer.hasImage) return;
  const request = ++revealRequest;
  try {
    const path = offer.id
      ? '/api/scratch-cards/admin/offers/' + encodeURIComponent(offer.id) + '/image'
      : '/admin/league/titan-league.png';
    const headers = offer.id ? { 'x-league-admin-key': sessionStorage.getItem('leagueAdminKey') || '' } : {};
    const response = await fetch(path, { headers });
    if (!response.ok) throw new Error('Image unavailable');
    const blob = await response.blob();
    const imageUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    if (request !== revealRequest) return;
    $('offerImage').src = imageUrl;
    $('offerImage').hidden = false;
    $('downloadImage').href = imageUrl;
    $('downloadImage').download = blob.type === 'image/jpeg' ? 'titan-offer.jpg' : 'titan-offer.png';
    $('downloadImage').hidden = false;
  } catch (_) {
    if (request === revealRequest) $('status').textContent = 'Reward revealed. The offer image could not load.';
  }
}
function coverage() {
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let clear = 0, total = 0;
  for (let i = 3; i < data.length; i += 64) { total++; if (data[i] < 80) clear++; }
  return clear / total;
}
function render() {
  const offer = offers[index];
  $('previewCard').classList.toggle('image-offer', !!offer.hasImage);
  $('offerTitle').textContent = offer.title;
  $('offerDescription').textContent = offer.description ?? '';
  $('sponsorName').textContent = offer.sponsorName;
  $('chapterName').textContent = offer.chapter;
  $('dots').replaceChildren();
  offers.forEach((_, position) => {
    const dot = document.createElement('span');
    if (position === index) dot.className = 'active';
    $('dots').append(dot);
  });
  drawCover();
}
canvas.addEventListener('pointerdown', event => {
  if (revealed) return;
  drawing = true; canvas.setPointerCapture(event.pointerId);
  const p = point(event); ctx.beginPath(); ctx.moveTo(p.x, p.y);
  scratch(event);
});
canvas.addEventListener('pointermove', scratch);
canvas.addEventListener('pointerup', () => { drawing = false; if (!revealed && coverage() >= .42) reveal(); });
canvas.addEventListener('pointercancel', () => { drawing = false; });
$('reset').addEventListener('click', drawCover);
$('reveal').addEventListener('click', reveal);
$('previous').addEventListener('click', () => { index = (index - 1 + offers.length) % offers.length; render(); });
$('next').addEventListener('click', () => { index = (index + 1) % offers.length; render(); });
window.addEventListener('resize', () => { if (!revealed) drawCover(); });

async function load() {
  const key = sessionStorage.getItem('leagueAdminKey');
  if (key) {
    try {
      const response = await fetch('/api/scratch-cards/admin/offers', { headers: { 'x-league-admin-key': key } });
      const json = await response.json();
      if (response.ok && json.success && json.data.length) offers = json.data;
    } catch (_) { /* Keep the sample preview available offline. */ }
  }
  const requested = Number(new URLSearchParams(location.search).get('offer'));
  const found = offers.findIndex(item => item.id === requested);
  if (found >= 0) index = found;
  render();
}
load();
