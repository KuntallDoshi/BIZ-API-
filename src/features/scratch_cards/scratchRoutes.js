const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { poolPromise, sql } = require('../../config/db');
const { protect } = require('../../middlewares/authMiddleware');
const { notifyMember } = require('../notifications/memberNotification');
const { getScratchMemberName } = require('./scratchNotifications');
const {
  ensureScratchSchema, validateOffer, getEligibleSponsor,
} = require('./scratchService');
const { getRules, isLeagueOpen } = require('../league/leagueService');

const router = express.Router();
const offerImageDirectory = path.resolve(__dirname, '../../../Uploads/OfferImages');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 6, parts: 8, fieldSize: 4096 },
}).single('image');

function readOfferImage(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  upload(req, res, error => {
    if (error) return bad(res, 'Upload one JPG or PNG of 3 MB or less.');
    next();
  });
}

function imageContentType(bytes) {
  if (bytes.length >= 24 &&
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.toString('ascii', 12, 16) === 'IHDR') return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
      bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217) return 'image/jpeg';
  return null;
}

async function sendImage(res, row) {
  let bytes;
  if (row?.fileName && /^[0-9a-f-]{36}\.(?:jpg|png)$/.test(row.fileName)) {
    try {
      bytes = await fs.readFile(path.join(offerImageDirectory, row.fileName));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  } else if (row && !row.fileName) {
    // Cards issued before disk storage retain their original image.
    bytes = row.bytes;
  }
  if (!bytes?.length) return res.status(404).json({ success: false, message: 'Offer image is unavailable.' });
  return res.set('Cache-Control', 'private, no-store').type(row.contentType).send(bytes);
}

async function discardImage(fileName) {
  if (!fileName) return;
  try {
    await fs.unlink(path.join(offerImageDirectory, fileName));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Unused scratch image cleanup failed:', error.message);
  }
}

function requireWebAdmin(req, res, next) {
  const expected = process.env.LEAGUE_ADMIN_KEY || '';
  if (expected.length < 16)
    return res.status(503).json({ success: false, message: 'Configure LEAGUE_ADMIN_KEY on the API server.' });
  const supplied = req.get('x-league-admin-key') || '';
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b))
    return res.status(401).json({ success: false, message: 'Invalid web admin key.' });
  next();
}

const wrap = handler => async (req, res) => {
  try {
    const pool = await poolPromise;
    if (!pool) throw new Error('Database unavailable');
    await ensureScratchSchema(pool);
    await handler(req, res, pool);
  } catch (error) {
    console.error('Scratch card API error:', error);
    if (res.headersSent) return;
    const duplicate = [2601, 2627].includes(error.number);
    res.status(duplicate ? 409 : error.statusCode || 500).json({
      success: false,
      message: duplicate ? 'This sponsor already has an offer.' :
        error.statusCode ? error.message : 'Scratch card request failed. Check server logs.',
    });
  }
};
const bad = (res, message) => res.status(400).json({ success: false, message });
const validId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const historyStatuses = new Set([
  'all', 'claimed', 'used', 'claimed_or_used', 'scratched', 'claimed_or_scratched',
  'unscratched', 'expired',
]);
const validHistoryDate = value => {
  if (value === undefined || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
};
function parseHistoryFilters(query) {
  const status = String(query.status || 'all').trim().toLowerCase();
  const member = String(query.member || '').trim();
  const sponsor = String(query.sponsor || '').trim();
  const from = query.from === undefined || query.from === '' ? null : String(query.from);
  const to = query.to === undefined || query.to === '' ? null : String(query.to);
  if (!historyStatuses.has(status)) return { error: 'Choose a valid card status.' };
  if (member.length > 120 || sponsor.length > 120)
    return { error: 'Member and sponsor search must be 120 characters or fewer.' };
  if (!validHistoryDate(from) || !validHistoryDate(to))
    return { error: 'Enter dates in YYYY-MM-DD format.' };
  if (from && to && from > to) return { error: 'The start date must be on or before the end date.' };
  return { status, member, sponsor, from, to };
}
function addHistoryFilterInputs(request, filters) {
  return request
    .input('Status', sql.VarChar(24), filters.status)
    .input('MemberSearch', sql.NVarChar(120), filters.member || null)
    .input('SponsorSearch', sql.NVarChar(120), filters.sponsor || null)
    .input('FromDate', sql.Date, filters.from ? new Date(`${filters.from}T00:00:00.000Z`) : null)
    .input('ToDate', sql.Date, filters.to ? new Date(`${filters.to}T00:00:00.000Z`) : null);
}
const historyWhereSql = `
  (@MemberSearch IS NULL OR m.MemberName LIKE N'%' + @MemberSearch + N'%'
    OR CONVERT(varchar(24), c.RecipientMemberID) LIKE '%' + @MemberSearch + '%')
  AND (@SponsorSearch IS NULL OR c.SponsorName LIKE N'%' + @SponsorSearch + N'%'
    OR CONVERT(varchar(24), c.SponsorMemberID) LIKE '%' + @SponsorSearch + '%')
  -- IssuedAt is stored in UTC; the admin's inclusive date filters use Asia/Kolkata.
  AND (@FromDate IS NULL OR c.IssuedAt >= DATEADD(MINUTE, -330, CONVERT(datetime2, @FromDate)))
  AND (@ToDate IS NULL OR c.IssuedAt < DATEADD(DAY, 1,
    DATEADD(MINUTE, -330, CONVERT(datetime2, @ToDate))))
  AND (@Status = 'all'
    OR (@Status = 'used' AND c.RedeemedAt IS NOT NULL)
    -- This combined history filter is historical: include every claim event,
    -- even if the card has since expired, plus any redeemed card.
    OR (@Status = 'claimed_or_used' AND (c.ClaimedAt IS NOT NULL OR c.RedeemedAt IS NOT NULL))
    OR (@Status = 'expired' AND c.RedeemedAt IS NULL AND c.ExpiresAt <= SYSUTCDATETIME())
    OR (@Status = 'claimed' AND c.RedeemedAt IS NULL AND c.ExpiresAt > SYSUTCDATETIME()
      AND c.ClaimedAt IS NOT NULL)
    OR (@Status = 'scratched' AND c.RedeemedAt IS NULL AND c.ExpiresAt > SYSUTCDATETIME()
      AND c.ClaimedAt IS NULL AND c.RevealedAt IS NOT NULL)
    OR (@Status = 'unscratched' AND c.RedeemedAt IS NULL AND c.ExpiresAt > SYSUTCDATETIME()
      AND c.ClaimedAt IS NULL AND c.RevealedAt IS NULL)
    OR (@Status = 'claimed_or_scratched' AND c.RedeemedAt IS NULL
      AND c.ExpiresAt > SYSUTCDATETIME()
      AND (c.ClaimedAt IS NOT NULL OR c.RevealedAt IS NOT NULL)))`;
const historyStatusSql = `CASE WHEN c.RedeemedAt IS NOT NULL THEN 'Used'
  WHEN c.ExpiresAt <= SYSUTCDATETIME() THEN 'Expired'
  WHEN c.ClaimedAt IS NOT NULL THEN 'Claimed'
  WHEN c.RevealedAt IS NOT NULL THEN 'Scratched'
  ELSE 'Unscratched' END`;
const historySelectSql = `SELECT c.CardID AS cardId, c.IssuedAt AS issuedAt,
  c.RecipientMemberID AS memberId, m.MemberName AS memberName,
  c.SponsorMemberID AS sponsorId, c.SponsorName AS sponsorName,
  c.SourceBusinessID AS sourceBusinessId,
  COALESCE(c.BusinessSponsorMemberID, b.ToMemberID) AS businessSponsorId,
  businessSponsor.MemberName AS businessSponsorName,
  c.OfferTitle AS title, c.OfferDescription AS description,
  c.ClaimedAt AS claimedAt, c.ExpiresAt AS expiresAt,
  ${historyStatusSql} AS status
FROM dbo.tbl_LeagueScratchCards c
LEFT JOIN dbo.tbl_MemberMaster m ON m.MemberID = c.RecipientMemberID
LEFT JOIN dbo.tbl_SeedBusinessMaster b ON b.SeedBusinessID = c.SourceBusinessID
LEFT JOIN dbo.tbl_MemberMaster businessSponsor
  ON businessSponsor.MemberID = COALESCE(c.BusinessSponsorMemberID, b.ToMemberID)`;
function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\u0000-\u0020]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
const exportHistoryDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const formatHistoryExportDate = value => value ? exportHistoryDate.format(new Date(value)) : '';

router.get('/my', protect, wrap(async (req, res, pool) => {
  const rules = await getRules(pool);
  const active = isLeagueOpen(rules);
  if (!active) return res.json({ success: true, data: {
    cards: [], league: { startDate: rules.startDate, endDate: rules.endDate, isActive: false },
  } });
  const memberId = Number(req.user.memberId);
  const result = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .query(`SELECT CardID AS cardId, OfferID AS offerId,
      SponsorMemberID AS sponsorMemberId, SponsorName AS sponsorName,
      Chapter AS chapter, SourceBusinessID AS sourceBusinessId,
      OfferTitle AS title, OfferDescription AS description,
      CAST(CASE WHEN ImageID IS NULL THEN 0 ELSE 1 END AS BIT) AS hasImage,
      IssuedAt AS issuedAt, ExpiresAt AS expiresAt,
      RevealedAt AS revealedAt, ClaimedAt AS claimedAt,
      RedeemedAt AS redeemedAt, RedemptionBusinessID AS redemptionBusinessId
      FROM dbo.tbl_LeagueScratchCards
      WHERE RecipientMemberID = @MemberID
      ORDER BY IssuedAt DESC, CardID DESC;`);
  res.json({ success: true, data: { cards: result.recordset,
    league: { startDate: rules.startDate, endDate: rules.endDate, isActive: true } } });
}));

router.get('/sponsor-history', protect, wrap(async (req, res, pool) => {
  const memberId = Number(req.user.memberId);
  if (!validId(memberId)) return res.status(401).json({ success: false, message: 'Invalid member.' });
  const before = req.query.before;
  if (before !== undefined && !validId(before)) return bad(res, 'Invalid history cursor.');
  const result = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .input('Before', sql.BigInt, before || null)
    .query(`
      SELECT TOP (51) c.CardID AS cardId, c.OfferTitle AS title,
        COALESCE(NULLIF(LTRIM(RTRIM(m.MemberName)), ''), 'A member') AS memberName,
        c.IssuedAt AS issuedAt, c.RevealedAt AS revealedAt, c.ClaimedAt AS claimedAt,
        c.RedeemedAt AS redeemedAt,
        CAST(CASE WHEN c.ExpiresAt <= SYSUTCDATETIME() AND c.RedeemedAt IS NULL
          THEN 1 ELSE 0 END AS BIT) AS expired
      FROM dbo.tbl_LeagueScratchCards c
      LEFT JOIN dbo.tbl_MemberMaster m ON m.MemberID = c.RecipientMemberID
      WHERE c.SponsorMemberID = @MemberID
        AND (@Before IS NULL OR c.CardID < @Before)
      ORDER BY c.CardID DESC;`);
  const rows = result.recordset;
  res.set('Cache-Control', 'private, no-store').json({
    success: true, data: { cards: rows.slice(0, 50), next: rows.length > 50 ? rows[49].cardId : null },
  });
}));

router.get('/available', protect, wrap(async (req, res, pool) => {
  if (!isLeagueOpen(await getRules(pool)))
    return res.json({ success: true, data: { cards: [] } });
  const sponsorMemberId = Number(req.query.sponsorMemberId);
  if (!validId(sponsorMemberId)) return bad(res, 'Select a sponsor.');
  const result = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), req.user.memberId)
    .input('SponsorMemberID', sql.Decimal(18, 0), sponsorMemberId)
    .query(`SELECT CardID AS cardId, OfferTitle AS title,
      OfferDescription AS description, ExpiresAt AS expiresAt
      FROM dbo.tbl_LeagueScratchCards
      WHERE RecipientMemberID = @MemberID AND SponsorMemberID = @SponsorMemberID
        AND ClaimedAt IS NOT NULL AND ExpiresAt > SYSUTCDATETIME()
        AND RedeemedAt IS NULL AND RedemptionBusinessID IS NULL
      ORDER BY IssuedAt DESC;`);
  res.json({ success: true, data: { cards: result.recordset } });
}));

router.get('/:id/image', protect, wrap(async (req, res, pool) => {
  if (!validId(req.params.id)) return bad(res, 'Invalid card ID.');
  const result = await pool.request()
    .input('CardID', sql.BigInt, req.params.id)
    .input('MemberID', sql.Decimal(18, 0), req.user.memberId)
    .query(`SELECT i.ContentType AS contentType, i.FileName AS fileName, i.Bytes AS bytes
      FROM dbo.tbl_LeagueScratchCards c
      JOIN dbo.tbl_ScratchOfferImages i ON i.ImageID = c.ImageID
      WHERE c.CardID = @CardID AND c.RecipientMemberID = @MemberID
        AND c.RevealedAt IS NOT NULL;`);
  return sendImage(res, result.recordset[0]);
}));

router.post('/:id/reveal', protect, wrap(async (req, res, pool) => {
  if (!isLeagueOpen(await getRules(pool)))
    return res.status(403).json({ success: false, message: 'Titan’s League rewards are outside the active league window.' });
  if (!validId(req.params.id)) return bad(res, 'Invalid card ID.');
  const result = await pool.request()
    .input('CardID', sql.BigInt, req.params.id)
    .input('MemberID', sql.Decimal(18, 0), req.user.memberId)
    .query(`UPDATE dbo.tbl_LeagueScratchCards
      SET RevealedAt = COALESCE(RevealedAt, SYSUTCDATETIME())
      OUTPUT INSERTED.CardID AS cardId, INSERTED.RevealedAt AS revealedAt
      WHERE CardID = @CardID AND RecipientMemberID = @MemberID
        AND ExpiresAt > SYSUTCDATETIME() AND RedeemedAt IS NULL;`);
  if (!result.recordset.length)
    return res.status(404).json({ success: false, message: 'Card not found or expired.' });
  res.json({ success: true, data: result.recordset[0] });
}));

router.post('/:id/claim', protect, wrap(async (req, res, pool) => {
  if (!isLeagueOpen(await getRules(pool)))
    return res.status(403).json({ success: false, message: 'Titan’s League rewards are outside the active league window.' });
  if (!validId(req.params.id)) return bad(res, 'Invalid card ID.');
  const result = await pool.request()
    .input('CardID', sql.BigInt, req.params.id)
    .input('MemberID', sql.Decimal(18, 0), req.user.memberId)
    .query(`SELECT CardID AS cardId
      FROM dbo.tbl_LeagueScratchCards
      WHERE CardID = @CardID AND RecipientMemberID = @MemberID
        AND RevealedAt IS NOT NULL AND ExpiresAt > SYSUTCDATETIME()
        AND RedeemedAt IS NULL;`);
  if (!result.recordset.length)
    return res.status(404).json({ success: false, message: 'Reveal the card before using this offer.' });
  const message = 'To claim this offer, first give business to this sponsor and select the offer in the Business Given form.';
  await notifyMember(pool, Number(req.user.memberId), 'How to use your sponsor offer', message);
  return res.status(409).json({ success: false, message });
}));

router.use('/admin', requireWebAdmin);
router.post('/admin/verify', (_req, res) => res.json({ success: true }));

router.get('/admin/history', wrap(async (req, res, pool) => {
  const before = req.query.before;
  if (before !== undefined && !validId(before)) return bad(res, 'Invalid history cursor.');
  const filters = parseHistoryFilters(req.query);
  if (filters.error) return bad(res, filters.error);
  const request = addHistoryFilterInputs(pool.request(), filters)
    .input('Before', sql.BigInt, before || null);
  const result = await request.query(`
    SELECT COUNT_BIG(*) AS issued, COUNT_BIG(c.ClaimedAt) AS claimed
    FROM dbo.tbl_LeagueScratchCards c
    LEFT JOIN dbo.tbl_MemberMaster m ON m.MemberID = c.RecipientMemberID
    WHERE ${historyWhereSql};
    SELECT TOP (51) * FROM (${historySelectSql}
      WHERE ${historyWhereSql} AND (@Before IS NULL OR c.CardID < @Before)) filtered
    ORDER BY cardId DESC;`);
  const rows = result.recordsets[1];
  res.json({ success: true, data: { ...result.recordsets[0][0],
    cards: rows.slice(0, 50), next: rows.length > 50 ? rows[49].cardId : null } });
}));

router.get('/admin/history/export', wrap(async (req, res, pool) => {
  const filters = parseHistoryFilters(req.query);
  if (filters.error) return bad(res, filters.error);
  const request = addHistoryFilterInputs(pool.request(), filters);
  const result = await request.query(`${historySelectSql}
    WHERE ${historyWhereSql}
    ORDER BY c.CardID DESC;`);
  const columns = [
    ['Issued (IST)', card => formatHistoryExportDate(card.issuedAt)],
    ['Card recipient', card => card.memberName || 'Member'],
    ['Recipient member ID', card => card.memberId],
    ['Business received by', card => card.businessSponsorName || 'Member'],
    ['Business sponsor member ID', card => card.businessSponsorId],
    ['Source business ID', card => card.sourceBusinessId],
    ['Offer supplied by', card => card.sponsorName],
    ['Offer sponsor member ID', card => card.sponsorId],
    ['Offer title', card => card.title],
    ['Offer description', card => card.description],
    ['Status', card => card.status],
    ['Claimed (IST)', card => formatHistoryExportDate(card.claimedAt)],
    ['Expires (IST)', card => formatHistoryExportDate(card.expiresAt)],
  ];
  const lines = [columns.map(([heading]) => csvCell(heading)).join(',')];
  for (const card of result.recordset)
    lines.push(columns.map(([, value]) => csvCell(value(card))).join(','));
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  res.status(200)
    .set('Content-Type', 'text/csv; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="scratch-card-history-${dateTag}.csv"`)
    .set('Cache-Control', 'private, no-store')
    .send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/admin/chapters', wrap(async (_req, res, pool) => {
  const result = await pool.request().query(`
    SELECT DISTINCT LTRIM(RTRIM(m.Chapter)) AS chapter
    FROM dbo.tbl_LeagueRoster r
    JOIN dbo.tbl_MemberMaster m ON m.MemberID = r.MemberID
    WHERE r.IsDeleted = 0 AND r.Role IN ('Platinum','Gold','Silver')
      AND m.Chapter IS NOT NULL AND LTRIM(RTRIM(m.Chapter)) <> ''
    ORDER BY chapter;`);
  res.json({ success: true, data: result.recordset });
}));

router.get('/admin/sponsors', wrap(async (req, res, pool) => {
  const chapter = String(req.query.chapter || '').trim();
  if (!chapter || chapter.length > 150) return bad(res, 'Choose a chapter.');
  const result = await pool.request()
    .input('Chapter', sql.NVarChar(150), chapter)
    .query(`SELECT DISTINCT m.MemberID AS memberId, m.MemberName AS name,
      m.Chapter AS chapter, ISNULL(m.BusinessName, '') AS businessName
      FROM dbo.tbl_LeagueRoster r
      JOIN dbo.tbl_MemberMaster m ON m.MemberID = r.MemberID
      WHERE r.IsDeleted = 0 AND r.Role IN ('Platinum','Gold','Silver')
        AND UPPER(LTRIM(RTRIM(m.Chapter))) = UPPER(@Chapter)
        AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(m.IsActive, ''),
          CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES','1','TRUE')
      ORDER BY name;`);
  res.json({ success: true, data: result.recordset });
}));

router.get('/admin/offers', wrap(async (_req, res, pool) => {
  const result = await pool.request().query(`
    SELECT OfferID AS id, SponsorMemberID AS sponsorMemberId,
      SponsorName AS sponsorName, Chapter AS chapter,
      Title AS title, Description AS description,
      CAST(CASE WHEN ImageID IS NULL THEN 0 ELSE 1 END AS BIT) AS hasImage,
      IsActive AS isActive, CreatedAt AS createdAt, UpdatedAt AS updatedAt
    FROM dbo.tbl_LeagueScratchOffers WHERE IsDeleted = 0
    ORDER BY UpdatedAt DESC, OfferID DESC;`);
  res.json({ success: true, data: result.recordset });
}));

router.get('/admin/offers/:id/image', wrap(async (req, res, pool) => {
  if (!validId(req.params.id)) return bad(res, 'Invalid offer ID.');
  const result = await pool.request().input('OfferID', sql.Int, Number(req.params.id))
    .query(`SELECT i.ContentType AS contentType, i.FileName AS fileName, i.Bytes AS bytes
      FROM dbo.tbl_LeagueScratchOffers o
      JOIN dbo.tbl_ScratchOfferImages i ON i.ImageID = o.ImageID
      WHERE o.OfferID = @OfferID AND o.IsDeleted = 0;`);
  return sendImage(res, result.recordset[0]);
}));

async function saveOffer(req, res, pool, id = null) {
  const chapter = String(req.body?.chapter || '').trim();
  if (!chapter || chapter.length > 150) return bad(res, 'Choose a sponsor chapter.');
  const type = req.file ? imageContentType(req.file.buffer) : null;
  if (req.file && !type) return bad(res, 'Choose a valid JPG or PNG image.');
  const removeImage = req.body?.removeImage === true || req.body?.removeImage === 'true';
  if (removeImage && req.file) return bad(res, 'Choose either to replace or remove the image.');
  let hasImage = Boolean(type);
  if (id && !hasImage && !removeImage) {
    const existing = await pool.request().input('OfferID', sql.Int, id)
      .query('SELECT ImageID FROM dbo.tbl_LeagueScratchOffers WHERE OfferID = @OfferID AND IsDeleted = 0;');
    if (!existing.recordset.length)
      return res.status(404).json({ success: false, message: 'Offer not found.' });
    hasImage = existing.recordset[0].ImageID != null;
  }
  let offer;
  try {
    offer = validateOffer({ ...req.body, isActive: req.body?.isActive !== 'false' && req.body?.isActive !== false }, { hasImage });
  } catch (error) {
    return bad(res, error.message);
  }
  const sponsor = await getEligibleSponsor(pool, offer.sponsorMemberId, chapter);
  if (!sponsor) return bad(res, 'Choose an active sponsor from the selected chapter.');
  const imageFileName = type
    ? crypto.randomUUID() + (type === 'image/jpeg' ? '.jpg' : '.png')
    : null;
  const request = pool.request()
    .input('RemoveImage', sql.Bit, removeImage)
    .input('ImageFileName', sql.VarChar(80), imageFileName)
    .input('ContentType', sql.VarChar(24), type)
    .input('SponsorMemberID', sql.Decimal(18, 0), sponsor.memberId)
    .input('SponsorName', sql.NVarChar(200), sponsor.name)
    .input('Chapter', sql.NVarChar(150), sponsor.chapter)
    .input('Title', sql.NVarChar(160), offer.title)
    .input('Description', sql.NVarChar(1200), offer.description)
    .input('IsActive', sql.Bit, offer.isActive);
  const saveImage = `SET XACT_ABORT ON;
      BEGIN TRANSACTION;
      DECLARE @ImageID INT;
      IF @ImageFileName IS NOT NULL
      BEGIN
        INSERT dbo.tbl_ScratchOfferImages (ContentType, FileName) VALUES (@ContentType, @ImageFileName);
        SET @ImageID = CONVERT(INT, SCOPE_IDENTITY());
      END;`;
  if (imageFileName) {
    await fs.mkdir(offerImageDirectory, { recursive: true });
    try {
      await fs.writeFile(path.join(offerImageDirectory, imageFileName), req.file.buffer, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') await discardImage(imageFileName);
      throw error;
    }
  }

  let result;
  try {
    if (id) {
      result = await request.input('OfferID', sql.Int, id).query(`
      ${saveImage}
      UPDATE dbo.tbl_LeagueScratchOffers SET
        ImageID = CASE WHEN @RemoveImage = 1 THEN NULL ELSE COALESCE(@ImageID, ImageID) END,
        SponsorMemberID = @SponsorMemberID, SponsorName = @SponsorName,
        Chapter = @Chapter, Title = @Title, Description = @Description,
        IsActive = @IsActive, UpdatedAt = SYSUTCDATETIME()
      OUTPUT INSERTED.OfferID AS id
      WHERE OfferID = @OfferID AND IsDeleted = 0;
      IF @@ROWCOUNT = 0 ROLLBACK TRANSACTION;
      ELSE COMMIT TRANSACTION;`);
      if (!result.recordset.length) {
        await discardImage(imageFileName);
        return res.status(404).json({ success: false, message: 'Offer not found.' });
      }
    } else {
      result = await request.query(`
      ${saveImage}
      INSERT INTO dbo.tbl_LeagueScratchOffers
        (SponsorMemberID, SponsorName, Chapter, Title, Description, IsActive, ImageID)
      OUTPUT INSERTED.OfferID AS id
      VALUES (@SponsorMemberID, @SponsorName, @Chapter, @Title, @Description, @IsActive, @ImageID);
      COMMIT TRANSACTION;`);
    }
  } catch (error) {
    // A duplicate offer rolls back the SQL transaction. Leave the file in
    // place when the outcome is unknown, such as a connection loss at commit.
    if ([2601, 2627].includes(error.number)) await discardImage(imageFileName);
    throw error;
  }
  res.status(id ? 200 : 201).json({ success: true, data: { id: result.recordset[0].id } });
}

router.post('/admin/offers', readOfferImage, wrap((req, res, pool) => saveOffer(req, res, pool)));
router.put('/admin/offers/:id', readOfferImage, wrap((req, res, pool) => {
  if (!validId(req.params.id)) return bad(res, 'Invalid offer ID.');
  return saveOffer(req, res, pool, Number(req.params.id));
}));
router.delete('/admin/offers/:id', wrap(async (req, res, pool) => {
  if (!validId(req.params.id)) return bad(res, 'Invalid offer ID.');
  const result = await pool.request().input('OfferID', sql.Int, Number(req.params.id))
    .query(`UPDATE dbo.tbl_LeagueScratchOffers
      SET IsDeleted = 1, IsActive = 0, UpdatedAt = SYSUTCDATETIME()
      WHERE OfferID = @OfferID AND IsDeleted = 0;`);
  if (!result.rowsAffected[0])
    return res.status(404).json({ success: false, message: 'Offer not found.' });
  res.json({ success: true });
}));

module.exports = router;
