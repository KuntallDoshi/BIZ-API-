const { sql } = require('../../config/db');

const subscriptionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function normalizeSubscriptionId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return subscriptionIdPattern.test(id) ? id : null;
}

async function savePushSubscription(pool, memberId, subscriptionId, token) {
  await pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .input('PlayerID', sql.VarChar(36), subscriptionId)
    .input('TokenID', sql.NVarChar(1000), token ?? null)
    .query(`
      SET XACT_ABORT ON;
      BEGIN TRANSACTION;
      DECLARE @resource NVARCHAR(255) = CONCAT('PushSubscription:', @PlayerID);
      DECLARE @lockResult INT;
      EXEC @lockResult = sys.sp_getapplock @Resource = @resource,
        @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 5000;
      IF @lockResult < 0 THROW 51000, 'Could not lock push subscription.', 1;

      DELETE FROM dbo.tbl_OneSignalPlayers
      WHERE PlayerID = @PlayerID AND MemberID <> @MemberID;

      UPDATE dbo.tbl_OneSignalPlayers
      SET TokenID = COALESCE(@TokenID, TokenID)
      WHERE PlayerID = @PlayerID AND MemberID = @MemberID;

      IF @@ROWCOUNT = 0
        INSERT INTO dbo.tbl_OneSignalPlayers (MemberID, PlayerID, TokenID)
        VALUES (@MemberID, @PlayerID, @TokenID);
      COMMIT;`);
}

module.exports = { normalizeSubscriptionId, savePushSubscription };
