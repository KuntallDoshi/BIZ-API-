// src/controllers/mobile/adController.js
const { poolPromise, sql } = require("../../config/db");
const fs = require('fs');
const path = require('path');

function mediaAvailable(mediaUrl) {
  const raw = String(mediaUrl || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!raw || /^https?:\/\//i.test(raw)) return null;
  if (!/^Uploads\/Ads\/[^/]+$/i.test(raw)) return false;
  const filename = path.basename(raw);
  return [path.join(__dirname, '..', '..', '..', 'Uploads', 'Ads', filename),
    path.join(process.cwd(), 'Uploads', 'Ads', filename)]
    .some((candidate) => fs.existsSync(candidate));
}

function publicMediaUrl(req, mediaUrl) {
  const raw = String(mediaUrl || '').trim().replace(/\\/g, '/');
  if (!raw) return raw;
  const host = String(req.get('host') || '').toLowerCase();
  const productionHost = host.split(':')[0] === 'apiv2.biztreez.com';
  const publicBase = (process.env.AD_MEDIA_PUBLIC_BASE_URL ||
    (productionHost
      ? 'https://biztreez.com/apiv2'
      : `${req.protocol}://${host}`)).replace(/\/+$/, '');

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (productionHost && url.hostname === 'apiv2.biztreez.com' &&
          /^\/Uploads\/Ads\//i.test(url.pathname)) {
        return `${publicBase}${url.pathname}${url.search}`;
      }
    } catch (_) {
      return raw;
    }
    return raw;
  }

  const cleanPath = raw.replace(/^\/+/, '');
  if (!/^Uploads\/Ads\//i.test(cleanPath)) return raw;
  return `${publicBase}/${cleanPath}`;
}

let adViewSchemaPromise;

/**
 * Keep every eligible ad impression instead of overwriting a member's old
 * view. The legacy table is copied once so existing member/ad history is not
 * lost, while tbl_AdSponsor.ViewsCount remains the lifetime source of truth.
 */
function ensureAdViewSchema(pool) {
  if (!adViewSchemaPromise) {
    adViewSchemaPromise = pool.request().batch(`
      IF OBJECT_ID(N'dbo.tbl_AdSponsor_ViewEvents', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.tbl_AdSponsor_ViewEvents
        (
          AdViewID BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_tbl_AdSponsor_ViewEvents PRIMARY KEY,
          AdID INT NOT NULL,
          MemberID INT NOT NULL,
          ViewedAt DATETIME2(0) NOT NULL
            CONSTRAINT DF_tbl_AdSponsor_ViewEvents_ViewedAt DEFAULT SYSUTCDATETIME()
        );

        -- Preserve the old member/ad records. Their exact timestamps were not
        -- stored, so mark them as historical and allow a fresh view now.
        IF OBJECT_ID(N'dbo.tbl_AdSponsor_Views', N'U') IS NOT NULL
        BEGIN
          INSERT INTO dbo.tbl_AdSponsor_ViewEvents (AdID, MemberID, ViewedAt)
          SELECT DISTINCT oldViews.AdID, oldViews.MemberID,
                 DATEADD(HOUR, -25, SYSUTCDATETIME())
          FROM dbo.tbl_AdSponsor_Views AS oldViews
          INNER JOIN dbo.tbl_AdSponsor AS ads ON ads.AdID = oldViews.AdID
          WHERE oldViews.AdID IS NOT NULL AND oldViews.MemberID IS NOT NULL;
        END
      END;

      IF NOT EXISTS
      (
        SELECT 1
        FROM sys.indexes
        WHERE object_id = OBJECT_ID(N'dbo.tbl_AdSponsor_ViewEvents')
          AND name = N'IX_tbl_AdSponsor_ViewEvents_MemberAdTime'
      )
      BEGIN
        CREATE INDEX IX_tbl_AdSponsor_ViewEvents_MemberAdTime
          ON dbo.tbl_AdSponsor_ViewEvents (AdID, MemberID, ViewedAt DESC);
      END;

      -- Repair totals only when saved history proves the total is too low.
      -- Never reduce a past count, including counts created before view history.
      ;WITH SavedCounts AS
      (
        SELECT AdID, COUNT_BIG(*) AS SavedViewCount
        FROM dbo.tbl_AdSponsor_ViewEvents
        GROUP BY AdID
      )
      UPDATE ads
      SET ViewsCount = CONVERT(INT, saved.SavedViewCount)
      FROM dbo.tbl_AdSponsor AS ads
      INNER JOIN SavedCounts AS saved ON saved.AdID = ads.AdID
      WHERE ISNULL(ads.ViewsCount, 0) < saved.SavedViewCount;
    `).catch((error) => {
      adViewSchemaPromise = null;
      throw error;
    });
  }

  return adViewSchemaPromise;
}

// --- MOBILE APP API ---
exports.getActiveSplashAd = async (req, res) => {
  try {
    const pool = await poolPromise;
    // Reading ads must not depend on creating the view-history table. Some
    // production database users can read ads but cannot run DDL.
    const result = await pool.request().query(`
      SELECT AdID, SponsorName, BusinessName, MediaType, MediaUrl,
             ISNULL(ViewsCount, 0) AS ViewsCount
      FROM dbo.tbl_AdSponsor 
      WHERE UPPER(LTRIM(RTRIM(ISNULL(IsActive, '')))) IN ('YES', '1', 'TRUE')
        AND UPPER(ISNULL(NULLIF(LTRIM(RTRIM(AdPlacement)), ''), 'SPLASH')) = 'SPLASH'
      ORDER BY AdID ASC
    `);

    if (result.recordset.length === 0) {
      return res.status(200).json({ success: true, hasAd: false });
    }

    return res.status(200).json({
      success: true,
      hasAd: true,
      data: result.recordset.map((ad) => ({
        ...ad,
        MediaUrl: publicMediaUrl(req, ad.MediaUrl),
      })),
    });
  } catch (err) {
    console.error("Error in getActiveSplashAd:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// --- ADMIN WEB PANEL APIs ---
exports.getAllAds = async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query("SELECT * FROM dbo.tbl_AdSponsor ORDER BY CreatedDate DESC");
    return res.status(200).json({
      success: true,
      data: result.recordset.map((ad) => ({
        ...ad,
        mediaAvailable: mediaAvailable(ad.MediaUrl),
        MediaUrl: publicMediaUrl(req, ad.MediaUrl),
      })),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.createAd = async (req, res) => {
  try {
    const { sponsorName, businessName, memberId, chapterName, adPlacement } = req.body;
    const adOwner = String(req.body.adOwner || 'SPONSOR').trim().toUpperCase();
    const file = req.file;

    if (!file) return res.status(400).json({ success: false, message: "Media file is required." });

    if (!['SPONSOR', 'BIZTREEZ'].includes(adOwner)) {
      if (file.path) fs.unlink(file.path, () => {});
      return res.status(400).json({ success: false, message: "Valid ad owner is required." });
    }

    const extension = path.extname(file.originalname).toLowerCase();
    const mediaType = ['.mp4', '.mov'].includes(extension) ? 'VIDEO' : 'IMAGE';
    if (adOwner === 'BIZTREEZ' && mediaType !== 'VIDEO') {
      if (file.path) fs.unlink(file.path, () => {});
      return res.status(400).json({ success: false, message: "Biztreez league ads must be video files." });
    }

    const storedSponsorName = adOwner === 'BIZTREEZ' ? 'Biztreez' : sponsorName;
    const storedBusinessName = adOwner === 'BIZTREEZ' ? "Titan's League" : businessName;
    const storedMemberId = adOwner === 'BIZTREEZ' ? null : (memberId ? parseInt(memberId) : null);
    const storedChapterName = adOwner === 'BIZTREEZ' ? 'All' : (chapterName || 'All');
    // Normalize path with forward slashes
    const mediaUrl = `Uploads/Ads/${file.filename}`.replace(/\\/g, '/');
    const placement = adPlacement || 'STORY';

    const pool = await poolPromise;
    await pool.request()
      .input("SponsorName", sql.NVarChar(250), storedSponsorName)
      .input("BusinessName", sql.NVarChar(250), storedBusinessName)
      .input("MediaType", sql.VarChar(20), mediaType)
      .input("MediaUrl", sql.NVarChar(sql.MAX), mediaUrl)
      .input("MemberID", sql.Int, storedMemberId)
      .input("ChapterName", sql.NVarChar(100), storedChapterName)
      .input("AdPlacement", sql.VarChar(20), placement)
      .query(`
        INSERT INTO dbo.tbl_AdSponsor 
        (SponsorName, BusinessName, MediaType, MediaUrl, IsActive, MemberID, ChapterName, ViewsCount, LikesCount, AdPlacement)
        VALUES 
        (@SponsorName, @BusinessName, @MediaType, @MediaUrl, 'Yes', @MemberID, @ChapterName, 0, 0, @AdPlacement)
      `);

    return res.status(201).json({ success: true, message: "Ad created successfully" });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.replaceAdMedia = async (req, res) => {
  try {
    const adId = Number(req.params.id);
    if (!Number.isInteger(adId) || adId <= 0 || !req.file) {
      return res.status(400).json({ success: false, message: 'Valid ad ID and media file are required.' });
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    const mediaType = ['.mp4', '.mov'].includes(ext) ? 'VIDEO' : 'IMAGE';
    const mediaUrl = `Uploads/Ads/${req.file.filename}`;
    const pool = await poolPromise;
    const result = await pool.request()
      .input('AdID', sql.Int, adId)
      .input('MediaType', sql.VarChar(20), mediaType)
      .input('MediaUrl', sql.NVarChar(sql.MAX), mediaUrl)
      .query(`
        UPDATE dbo.tbl_AdSponsor
        SET MediaType = @MediaType, MediaUrl = @MediaUrl
        WHERE AdID = @AdID;
        SELECT @@ROWCOUNT AS updated;
      `);
    if (!result.recordset?.[0]?.updated) {
      return res.status(404).json({ success: false, message: 'Ad not found.' });
    }
    return res.status(200).json({ success: true, message: 'Ad media replaced. Existing views were kept.' });
  } catch (err) {
    console.error('Replace ad media failed:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteAd = async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await poolPromise;
    await pool.request()
      .input("AdID", sql.Int, id)
      .query("DELETE FROM dbo.tbl_AdSponsor WHERE AdID = @AdID");

    return res.status(200).json({ success: true, message: "Ad deleted" });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// --- MOBILE METRICS ENDPOINTS ---
exports.recordAdView = async (req, res) => {
  let transaction;
  try {
    const { adId, memberId } = req.body;
    const parsedAdId = Number(adId);
    const parsedMemberId = Number(memberId);

    if (!Number.isInteger(parsedAdId) || parsedAdId <= 0 ||
        !Number.isInteger(parsedMemberId) || parsedMemberId <= 0) {
      return res.status(400).json({
        success: false,
        message: "A valid Ad ID and Member ID are required",
      });
    }

    const pool = await poolPromise;
    await ensureAdViewSchema(pool);

    transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    const result = await new sql.Request(transaction)
      .input('AdID', sql.Int, parsedAdId)
      .input('MemberID', sql.Int, parsedMemberId)
      .query(`
        DECLARE @Counted BIT = 0;

        -- Lock this ad while checking and saving, preventing simultaneous app
        -- requests from adding two views for the same member.
        IF EXISTS
        (
          SELECT 1
          FROM dbo.tbl_AdSponsor WITH (UPDLOCK, HOLDLOCK)
          WHERE AdID = @AdID
        )
        BEGIN
          IF NOT EXISTS
          (
            SELECT 1
            FROM dbo.tbl_AdSponsor_ViewEvents WITH (UPDLOCK, HOLDLOCK)
            WHERE AdID = @AdID
              AND MemberID = @MemberID
              AND ViewedAt >= DATEADD(HOUR, -24, SYSUTCDATETIME())
          )
          BEGIN
            INSERT INTO dbo.tbl_AdSponsor_ViewEvents (AdID, MemberID)
            VALUES (@AdID, @MemberID);

            UPDATE dbo.tbl_AdSponsor
            SET ViewsCount = ISNULL(ViewsCount, 0) + 1
            WHERE AdID = @AdID;

            SET @Counted = 1;
          END;

          SELECT @Counted AS counted, ISNULL(ViewsCount, 0) AS viewsCount
          FROM dbo.tbl_AdSponsor
          WHERE AdID = @AdID;
        END;
      `);

    if (result.recordset.length === 0) {
      await transaction.rollback();
      transaction = null;
      return res.status(404).json({ success: false, message: "Ad not found" });
    }

    await transaction.commit();
    transaction = null;

    const saved = result.recordset[0];
    return res.status(200).json({
      success: true,
      counted: Boolean(saved.counted),
      viewsCount: Number(saved.viewsCount) || 0,
      message: saved.counted
        ? "View saved"
        : "View already counted within the last 24 hours",
    });
  } catch (err) {
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackError) {
        console.error("Ad view rollback failed:", rollbackError);
      }
    }
    console.error("Error in recordAdView:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.toggleAdLike = async (req, res) => {
  try {
    const { adId, memberId } = req.body;
    if (!adId || !memberId) return res.status(400).json({ success: false, message: "Ad ID and Member ID required" });

    const pool = await poolPromise;
    const checkLike = await pool.request()
      .input('AdID', sql.Int, parseInt(adId))
      .input('MemberID', sql.Int, parseInt(memberId))
      .query(`SELECT 1 FROM dbo.tbl_AdSponsor_Likes WHERE AdID = @AdID AND MemberID = @MemberID`);

    if (checkLike.recordset.length === 0) {
      await pool.request()
        .input('AdID', sql.Int, parseInt(adId))
        .input('MemberID', sql.Int, parseInt(memberId))
        .query(`
          INSERT INTO dbo.tbl_AdSponsor_Likes (AdID, MemberID) VALUES (@AdID, @MemberID);
          UPDATE dbo.tbl_AdSponsor SET LikesCount = ISNULL(LikesCount, 0) + 1 WHERE AdID = @AdID;
        `);
      return res.status(200).json({ success: true, liked: true });
    } else {
      return res.status(200).json({ success: true, liked: false, message: "Already liked" });
    }
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
