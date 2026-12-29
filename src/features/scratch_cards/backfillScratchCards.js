// Run from the API directory. Add --apply to issue cards and send notifications.
const { poolPromise, sql } = require('../../config/db');
const { getRules, isLeagueOpen } = require('../league/leagueService');
const {
  MIN_SCRATCH_BUSINESS_AMOUNT, ensureScratchSchema, issueCardForApproval,
} = require('./scratchService');
const { notifyScratchCardIssued } = require('./scratchNotifications');

const candidateFilter = `
  UPPER(LTRIM(RTRIM(ISNULL(b.IsApproved, 'No')))) IN ('YES', '1', 'TRUE')
  AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', ''))
      IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
  AND b.FromMemberID > 0 AND b.ToMemberID > 0 AND b.FromMemberID <> b.ToMemberID
  AND CAST(ISNULL(b.Amount, 0) AS DECIMAL(18, 2)) >= @MinAmount
  AND CONVERT(date, COALESCE(b.CreatedDate, b.SeedBusinessDate)) BETWEEN @StartDate AND @EndDate
  AND NOT EXISTS (SELECT 1 FROM dbo.tbl_LeagueScratchCards c
    WHERE c.SourceBusinessID = b.SeedBusinessID)`;

function withLeagueWindow(request, rules) {
  return request
    .input('StartDate', sql.Date, new Date(`${rules.startDate}T00:00:00Z`))
    .input('EndDate', sql.Date, new Date(`${rules.endDate}T00:00:00Z`))
    .input('MinAmount', sql.Decimal(18, 2), MIN_SCRATCH_BUSINESS_AMOUNT);
}

async function issueMissingCard(pool, rules, businessId) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    // Match the approval lock order: business row first, then the giver's award lock.
    const result = await withLeagueWindow(new sql.Request(transaction), rules)
      .input('BusinessID', sql.Decimal(18, 0), businessId)
      .query(`
        SELECT b.FromMemberID, b.ToMemberID, CAST(b.Amount AS DECIMAL(18, 2)) AS Amount
        FROM dbo.tbl_SeedBusinessMaster b WITH (UPDLOCK, HOLDLOCK)
        WHERE b.SeedBusinessID = @BusinessID AND ${candidateFilter};`);
    const row = result.recordset[0];
    const memberId = Number(row?.FromMemberID);
    const card = row ? await issueCardForApproval(transaction, {
      businessId, recipientMemberId: memberId, sponsorMemberId: Number(row.ToMemberID),
      amount: Number(row.Amount), isInLeague: isLeagueOpen(rules), leagueEndDate: rules.endDate,
    }) : null;
    await transaction.commit();
    return { memberId, card };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

async function backfill(pool, apply) {
  await ensureScratchSchema(pool);
  const rules = await getRules(pool);
  const { recordset: [summary] } = await withLeagueWindow(pool.request(), rules)
    .query(`SELECT DB_NAME() AS databaseName, COUNT_BIG(*) AS candidates
      FROM dbo.tbl_SeedBusinessMaster b WHERE ${candidateFilter};`);
  console.log(`Database: ${summary.databaseName}. League: ${rules.startDate} to ${rules.endDate}.`);
  console.log(`Approved business entries without a card: ${summary.candidates}.`);
  const leagueOpen = isLeagueOpen(rules);
  if (apply && !leagueOpen) throw new Error('The league must be open to issue cards.');
  if (!apply) console.log('Preview of approved business entries missing a card:');

  let after = 0;
  let previewed = 0;
  let ready = 0;
  let issued = 0;
  let skipped = 0;
  let undelivered = 0;
  while (!apply || isLeagueOpen(rules)) {
    const { recordset: batch } = await withLeagueWindow(pool.request(), rules)
      .input('After', sql.Decimal(18, 0), after)
      .query(`SELECT TOP (100) b.SeedBusinessID AS businessId,
          COALESCE(NULLIF(LTRIM(RTRIM(m.MemberName)), ''), CONCAT('Member #', b.FromMemberID)) AS memberName,
          CAST(b.Amount AS DECIMAL(18, 2)) AS amount,
          CAST(CASE WHEN EXISTS (
            SELECT 1 FROM dbo.tbl_LeagueScratchOffers o
            WHERE o.IsActive = 1 AND o.IsDeleted = 0
              AND o.SponsorMemberID <> b.FromMemberID AND o.SponsorMemberID <> b.ToMemberID
              AND EXISTS (SELECT 1 FROM dbo.tbl_LeagueRoster r
                WHERE r.MemberID = o.SponsorMemberID AND r.IsDeleted = 0
                  AND r.Role IN ('Platinum','Gold','Silver'))
          ) THEN 1 ELSE 0 END AS BIT) AS hasEligibleOffer
        FROM dbo.tbl_SeedBusinessMaster b
        LEFT JOIN dbo.tbl_MemberMaster m ON m.MemberID = b.FromMemberID
        WHERE b.SeedBusinessID > @After AND ${candidateFilter}
        ORDER BY b.SeedBusinessID;`);
    if (batch.length === 0) break;
    for (const { businessId, memberName, amount, hasEligibleOffer } of batch) {
      after = businessId;
      if (!apply) {
        const canIssue = leagueOpen && hasEligibleOffer;
        const status = !leagueOpen ? 'Outside league window' :
          canIssue ? 'Ready for a scratch card' : 'No eligible sponsor offer';
        console.log(`${memberName} | Business #${businessId} | ₹${Number(amount).toFixed(2)} | ${status}`);
        previewed++;
        if (canIssue) ready++;
        continue;
      }
      if (!isLeagueOpen(rules)) break;
      const { memberId, card } = await issueMissingCard(pool, rules, businessId);
      if (card) {
        issued++;
        console.log(`Issued to ${memberName} | Business #${businessId} | Card #${card.cardId} | ${card.sponsorName} · ${card.offerTitle}`);
        try {
          const results = await notifyScratchCardIssued(pool, memberId, card);
          undelivered += results.filter(result => !result.saved && !result.pushed).length;
        } catch (error) {
          undelivered++;
          console.error(`Notification attempt failed for business ${businessId}:`, error.message);
        }
      } else {
        skipped++;
      }
    }
  }
  if (!apply) {
    console.log(`Preview complete. ${ready} of ${previewed} entries are ready. Sponsor offers are selected when cards are issued.`);
    return;
  }
  console.log(`Cards issued: ${issued}. Entries skipped (no eligible offer or already processed): ${skipped}.`);
  if (undelivered) console.log(`Notification attempts with no confirmed delivery: ${undelivered}.`);
  if (!isLeagueOpen(rules)) console.log('The league closed during the backfill.');
}

async function main() {
  const pool = await poolPromise;
  if (!pool) throw new Error('Database unavailable.');
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== '--apply'))
      throw new Error('Use no arguments to preview, or --apply to issue cards.');
    await backfill(pool, args[0] === '--apply');
  } finally {
    await pool.close();
  }
}

main().catch(error => {
  console.error('Scratch card backfill failed:', error.message);
  process.exitCode = 1;
});
