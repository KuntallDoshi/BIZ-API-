const DAILY_ENTRY_LIMIT_MESSAGES = {
  BUSINESS: "You have already done business with this member today.",
  REFERENCE: "You have already given a reference to this member today.",
};
const dailyEntryLimitMessage = type => DAILY_ENTRY_LIMIT_MESSAGES[String(type).toUpperCase()];
const businessApprovalLimitMessage = entryDate =>
  `A business entry in this direction for ${entryDate || "the selected date"} is already approved. This entry remains pending.`;

// New-entry checks default to the current India date. Approval checks pass the
// saved SeedBusinessDate so approving tomorrow still counts against the entry day.
async function hasEntryToday(transaction, sql, {
  type, fromMemberId, toMemberId, excludeEntryId = null,
  entryDate = null, approvedOnly = false,
}) {
  const entryType = String(type || "").toUpperCase();
  const result = await new sql.Request(transaction)
    .input("entryType", sql.VarChar(20), entryType)
    .input("fromMemberId", sql.Decimal(18, 0), fromMemberId)
    .input("toMemberId", sql.Decimal(18, 0), toMemberId)
    .input("excludeEntryId", sql.Decimal(18, 0), excludeEntryId)
    .input("entryDate", sql.Date, entryDate)
    .input("approvedOnly", sql.Bit, approvedOnly)
    .query(`
      DECLARE @todayIST date = CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS date);
      DECLARE @checkDate date = COALESCE(@entryDate, @todayIST);
      DECLARE @resource nvarchar(255) = CONCAT('LeagueDaily:', @entryType, ':',
        @fromMemberId, ':', @toMemberId, ':', CONVERT(char(10), @checkDate, 23));
      DECLARE @lockResult int;
      EXEC @lockResult = sys.sp_getapplock @Resource = @resource,
        @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000;
      IF @lockResult < 0 THROW 51000, 'Could not reserve the league entry date.', 1;
      SELECT TOP (1) SeedBusinessID
      FROM dbo.tbl_SeedBusinessMaster
      WHERE FromMemberID = @fromMemberId AND ToMemberID = @toMemberId
        AND (@excludeEntryId IS NULL OR SeedBusinessID <> @excludeEntryId)
        AND ((@entryType = 'BUSINESS' AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB'))
          OR (@entryType = 'REFERENCE' AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) IN ('SEEDPASS', 'REFERENCE', 'REFERRAL')))
        AND CAST(SeedBusinessDate AS date) = @checkDate
        AND (@approvedOnly = 0 OR
          UPPER(LTRIM(RTRIM(ISNULL(IsApproved, '')))) IN ('YES', '1', 'TRUE'))
      ORDER BY SeedBusinessID DESC;
    `);
  return result.recordset.length > 0;
}
module.exports = {
  dailyEntryLimitMessage, businessApprovalLimitMessage, hasEntryToday,
};
