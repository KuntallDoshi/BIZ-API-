const { sql } = require('../../config/db');
const { ensureLeagueSchema } = require('../league/leagueService');

const MIN_SCRATCH_BUSINESS_AMOUNT = 501;

let schemaPromise;
async function ensureScratchSchema(pool) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await ensureLeagueSchema(pool);
      await pool.request().query(`
        IF OBJECT_ID(N'dbo.tbl_LeagueScratchOffers', N'U') IS NULL
        BEGIN
          CREATE TABLE dbo.tbl_LeagueScratchOffers (
            OfferID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
            SponsorMemberID DECIMAL(18,0) NOT NULL,
            SponsorName NVARCHAR(200) NOT NULL,
            Chapter NVARCHAR(150) NOT NULL,
            Title NVARCHAR(160) NOT NULL,
            Description NVARCHAR(1200) NOT NULL,
            IsActive BIT NOT NULL DEFAULT 1,
            IsDeleted BIT NOT NULL DEFAULT 0,
            CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
            UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
          );
          CREATE UNIQUE INDEX UX_LeagueScratchOffers_OnePerSponsor
            ON dbo.tbl_LeagueScratchOffers(SponsorMemberID)
            WHERE IsDeleted = 0;
        END;
        IF OBJECT_ID(N'dbo.tbl_LeagueScratchCards', N'U') IS NULL
        BEGIN
          CREATE TABLE dbo.tbl_LeagueScratchCards (
            CardID BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
            RecipientMemberID DECIMAL(18,0) NOT NULL,
            SponsorMemberID DECIMAL(18,0) NOT NULL,
            OfferID INT NOT NULL,
            SourceBusinessID DECIMAL(18,0) NOT NULL,
            OfferTitle NVARCHAR(160) NOT NULL,
            OfferDescription NVARCHAR(1200) NOT NULL,
            SponsorName NVARCHAR(200) NOT NULL,
            Chapter NVARCHAR(150) NOT NULL,
            IssuedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
            ExpiresAt DATETIME2 NOT NULL,
            RevealedAt DATETIME2 NULL,
            ClaimedAt DATETIME2 NULL,
            RedemptionBusinessID DECIMAL(18,0) NULL,
            RedeemedAt DATETIME2 NULL
          );
          CREATE UNIQUE INDEX UX_LeagueScratchCards_SourceBusiness
            ON dbo.tbl_LeagueScratchCards(SourceBusinessID);
          CREATE INDEX IX_LeagueScratchCards_Recipient
            ON dbo.tbl_LeagueScratchCards(RecipientMemberID, IssuedAt DESC);
        END;
        IF OBJECT_ID(N'dbo.tbl_ScratchOfferImages', N'U') IS NULL
        BEGIN
          CREATE TABLE dbo.tbl_ScratchOfferImages (
            ImageID INT IDENTITY(1,1) PRIMARY KEY,
            ContentType VARCHAR(24) NOT NULL,
            FileName VARCHAR(80) NULL,
            Bytes VARBINARY(MAX) NULL
          );
        END;
        IF COL_LENGTH('dbo.tbl_ScratchOfferImages', 'FileName') IS NULL
          ALTER TABLE dbo.tbl_ScratchOfferImages ADD FileName VARCHAR(80) NULL;
        IF EXISTS (SELECT 1 FROM sys.columns
          WHERE object_id = OBJECT_ID('dbo.tbl_ScratchOfferImages')
            AND name = 'Bytes' AND is_nullable = 0)
          ALTER TABLE dbo.tbl_ScratchOfferImages ALTER COLUMN Bytes VARBINARY(MAX) NULL;
        IF COL_LENGTH('dbo.tbl_LeagueScratchOffers', 'ImageID') IS NULL
          ALTER TABLE dbo.tbl_LeagueScratchOffers ADD ImageID INT NULL;
        IF COL_LENGTH('dbo.tbl_LeagueScratchCards', 'ImageID') IS NULL
          ALTER TABLE dbo.tbl_LeagueScratchCards ADD ImageID INT NULL;
        IF COL_LENGTH('dbo.tbl_LeagueScratchCards', 'BusinessSponsorMemberID') IS NULL
          ALTER TABLE dbo.tbl_LeagueScratchCards ADD BusinessSponsorMemberID DECIMAL(18,0) NULL;
        IF OBJECT_ID(N'dbo.tbl_ScratchReminder', N'U') IS NULL
        BEGIN
          CREATE TABLE dbo.tbl_ScratchReminder (
            MemberID DECIMAL(18,0) NOT NULL,
            SlotUTC DATETIME2 NOT NULL,
            PushKey UNIQUEIDENTIFIER NOT NULL,
            LastAttempt DATETIME2 NOT NULL,
            PushedAt DATETIME2 NULL,
            PRIMARY KEY (MemberID, SlotUTC)
          );
        END;
      `);
    })().catch(error => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

function validateOffer(raw, { hasImage = false } = {}) {
  const sponsorMemberId = Number(raw?.sponsorMemberId);
  const title = String(raw?.title || '').trim();
  const description = String(raw?.description || '').replace(/\r\n?/g, '\n');
  const active = raw?.isActive !== false;
  if (!Number.isSafeInteger(sponsorMemberId) || sponsorMemberId <= 0)
    throw new Error('Select a sponsor member.');
  if (title.length < 3 || title.length > 160)
    throw new Error('Offer title must be 3–160 characters.');
  if (description.length > 1200)
    throw new Error('Offer text can be at most 1,200 characters.');
  if (!hasImage && description.trim().length < 8)
    throw new Error('Enter at least 8 characters for a text offer, or upload an image.');
  return { sponsorMemberId, title, description, isActive: active };
}

async function getEligibleSponsor(pool, memberId, chapter) {
  const result = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .input('Chapter', sql.NVarChar(150), chapter || '')
    .query(`
      SELECT TOP 1 m.MemberID AS memberId, m.MemberName AS name,
        LTRIM(RTRIM(m.Chapter)) AS chapter
      FROM dbo.tbl_MemberMaster m
      WHERE m.MemberID = @MemberID
        AND (@Chapter = '' OR UPPER(LTRIM(RTRIM(m.Chapter))) = UPPER(@Chapter))
        AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(m.IsActive, ''),
          CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES','1','TRUE')
        AND EXISTS (SELECT 1 FROM dbo.tbl_LeagueRoster r
          WHERE r.MemberID = m.MemberID AND r.IsDeleted = 0
            AND r.Role IN ('Platinum','Gold','Silver'));
    `);
  return result.recordset[0] || null;
}

async function issueCardForApproval(transaction, {
  businessId, recipientMemberId, sponsorMemberId, amount, isInLeague, leagueEndDate,
}) {
  if (!isInLeague || Number(recipientMemberId) === Number(sponsorMemberId) ||
      !Number.isFinite(amount) || amount < MIN_SCRATCH_BUSINESS_AMOUNT ||
      !/^\d{4}-\d{2}-\d{2}$/.test(String(leagueEndDate || ''))) return null;
  const preferDemoImage = process.env.NODE_ENV === 'development' &&
    Boolean(process.env.LEAGUE_DEMO_START) && process.env.LEAGUE_DEMO_PREFER_IMAGE === '1';
  const request = new sql.Request(transaction)
    .input('PreferDemoImage', sql.Bit, preferDemoImage)
    .input('BusinessID', sql.Decimal(18, 0), businessId)
    .input('RecipientMemberID', sql.Decimal(18, 0), recipientMemberId)
    .input('BusinessSponsorID', sql.Decimal(18, 0), sponsorMemberId)
    .input('LeagueEndDate', sql.Date, new Date(`${leagueEndDate}T00:00:00Z`));
  const result = await request.query(`
    -- Serialize the history read and card insert for this giver across approvals.
    DECLARE @resource NVARCHAR(255) = CONCAT('ScratchAward:', @RecipientMemberID);
    DECLARE @lockResult INT;
    EXEC @lockResult = sys.sp_getapplock @Resource = @resource,
      @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000;
    IF @lockResult < 0 THROW 51000, 'Could not reserve scratch card rotation.', 1;

    DECLARE @NowUTC DATETIME2 = SYSUTCDATETIME();
    DECLARE @LeagueEndUTC DATETIME2 =
      DATEADD(minute, -330, DATEADD(day, 1, CAST(@LeagueEndDate AS DATETIME2)));

    INSERT INTO dbo.tbl_LeagueScratchCards
      (RecipientMemberID, SponsorMemberID, OfferID, SourceBusinessID,
       OfferTitle, OfferDescription, SponsorName, Chapter, ImageID, BusinessSponsorMemberID, ExpiresAt)
    OUTPUT INSERTED.CardID AS cardId,
      INSERTED.SponsorMemberID AS sponsorMemberId,
      INSERTED.SponsorName AS sponsorName,
      INSERTED.OfferTitle AS offerTitle
    SELECT TOP (1) @RecipientMemberID, o.SponsorMemberID, o.OfferID, @BusinessID,
      o.Title, o.Description, o.SponsorName, o.Chapter, o.ImageID, @BusinessSponsorID,
      CASE WHEN DATEADD(day, 7, @NowUTC) < @LeagueEndUTC
        THEN DATEADD(day, 7, @NowUTC) ELSE @LeagueEndUTC END
    FROM dbo.tbl_LeagueScratchOffers o
    OUTER APPLY (
      SELECT MAX(c.CardID) AS lastCardId
      FROM dbo.tbl_LeagueScratchCards c
      WHERE c.RecipientMemberID = @RecipientMemberID
        AND c.SponsorMemberID = o.SponsorMemberID
    ) history
    WHERE @NowUTC < @LeagueEndUTC
      AND o.SponsorMemberID <> @BusinessSponsorID
      AND o.SponsorMemberID <> @RecipientMemberID
      AND o.IsActive = 1 AND o.IsDeleted = 0
      AND EXISTS (SELECT 1 FROM dbo.tbl_LeagueRoster sponsorRole
        WHERE sponsorRole.MemberID = o.SponsorMemberID
          AND sponsorRole.IsDeleted = 0
          AND sponsorRole.Role IN ('Platinum','Gold','Silver'))
      AND NOT EXISTS (SELECT 1 FROM dbo.tbl_LeagueScratchCards c WITH (UPDLOCK, HOLDLOCK)
        WHERE c.SourceBusinessID = @BusinessID)
    -- SQL Server sorts NULL first. NEWID breaks ties among unseen sponsors.
    ORDER BY history.lastCardId ASC,
      CASE WHEN @PreferDemoImage = 1 AND o.ImageID IS NOT NULL THEN 0 ELSE 1 END,
      NEWID();
  `);
  return result.recordset[0] || null;
}

async function reserveClaimedCard(transaction, {
  cardId, recipientMemberId, sponsorMemberId, businessId,
}) {
  const result = await new sql.Request(transaction)
    .input('CardID', sql.BigInt, cardId)
    .input('RecipientMemberID', sql.Decimal(18, 0), recipientMemberId)
    .input('SponsorMemberID', sql.Decimal(18, 0), sponsorMemberId)
    .input('BusinessID', sql.Decimal(18, 0), businessId)
    .query(`
      UPDATE dbo.tbl_LeagueScratchCards
      SET RedemptionBusinessID = @BusinessID,
          ClaimedAt = COALESCE(ClaimedAt, SYSUTCDATETIME())
      OUTPUT INSERTED.CardID AS cardId
      WHERE CardID = @CardID AND RecipientMemberID = @RecipientMemberID
        AND SponsorMemberID = @SponsorMemberID
        AND RevealedAt IS NOT NULL AND ExpiresAt > SYSUTCDATETIME()
        AND RedeemedAt IS NULL AND RedemptionBusinessID IS NULL;
    `);
  return result.recordset.length === 1;
}

async function redeemReservedCard(transaction, businessId) {
  const result = await new sql.Request(transaction)
    .input('BusinessID', sql.Decimal(18, 0), businessId)
    .query(`
      UPDATE dbo.tbl_LeagueScratchCards
      SET RedeemedAt = SYSUTCDATETIME()
      OUTPUT INSERTED.CardID AS cardId,
        INSERTED.RecipientMemberID AS recipientMemberId,
        INSERTED.SponsorMemberID AS sponsorMemberId,
        INSERTED.OfferTitle AS offerTitle
      WHERE RedemptionBusinessID = @BusinessID
        AND RedeemedAt IS NULL AND ClaimedAt IS NOT NULL;
    `);
  return result.recordset[0] || null;
}

module.exports = {
  MIN_SCRATCH_BUSINESS_AMOUNT, ensureScratchSchema, validateOffer, getEligibleSponsor,
  issueCardForApproval, reserveClaimedCard, redeemReservedCard,
};
