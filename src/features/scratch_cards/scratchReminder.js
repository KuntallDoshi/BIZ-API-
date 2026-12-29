const { poolPromise, sql } = require('../../config/db');
const { getRules, isLeagueOpen } = require('../league/leagueService');
const { ensureScratchSchema } = require('./scratchService');
const { sendPushToMember } = require('../../utils/oneSignal');

const title = 'Your scratch card is waiting';
const message = 'Open Titan’s League to scratch your sponsor reward before it expires.';
const minute = 60000;
const reminderHours = [9, 14, 19];
let running = false;

function currentSlot() {
  const now = Date.now();
  const local = new Date(now + 330 * minute);
  if (!reminderHours.includes(local.getUTCHours())) return null;
  local.setUTCMinutes(0, 0, 0);
  return new Date(local.getTime() - 330 * minute);
}

async function remind(pool, memberId, slot) {
  const request = () => pool.request()
    .input('member', sql.Decimal(18, 0), memberId)
    .input('slot', sql.DateTime2, slot);
  // Store the inbox entry and the retryable push together; all workers reuse its key.
  const result = await request().input('title', sql.NVarChar(200), title)
    .input('message', sql.NVarChar(sql.MAX), message).query(`
      SET XACT_ABORT ON;
      BEGIN TRANSACTION;
      DECLARE @now DATETIME2 = SYSUTCDATETIME(), @key UNIQUEIDENTIFIER;
      IF @now < DATEADD(hour, 1, @slot) AND EXISTS (
        SELECT 1 FROM dbo.tbl_LeagueScratchCards
        WHERE RecipientMemberID = @member AND IssuedAt <= @slot
          AND RevealedAt IS NULL AND ExpiresAt > @now)
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM dbo.tbl_ScratchReminder WITH (UPDLOCK, HOLDLOCK)
            WHERE MemberID = @member AND SlotUTC = @slot)
        BEGIN
          SET @key = NEWID();
          INSERT dbo.tbl_ScratchReminder (MemberID, SlotUTC, PushKey, LastAttempt)
            VALUES (@member, @slot, @key, @now);
          INSERT dbo.tbl_Notification (NotificationType, NotificationMsg) VALUES (@title, @message);
          DECLARE @notice INT = SCOPE_IDENTITY();
          INSERT dbo.tbl_NotificationDetail (NotificationID, MemberID, NotificationDate, IsRead)
            VALUES (@notice, @member, GETDATE(), 0);
        END
        ELSE
          UPDATE dbo.tbl_ScratchReminder SET @key = PushKey, LastAttempt = @now
          WHERE MemberID = @member AND SlotUTC = @slot AND PushedAt IS NULL
            AND LastAttempt <= DATEADD(minute, -5, @now);
      END;
      COMMIT;
      SELECT @key AS pushKey;`);
  const key = result.recordset[0].pushKey;
  if (!key) return;
  const push = await sendPushToMember(memberId, title, message, key);
  if (push.sent) await request().query(`UPDATE dbo.tbl_ScratchReminder SET PushedAt = SYSUTCDATETIME()
    WHERE MemberID = @member AND SlotUTC = @slot`);
}

async function run() {
  const slot = currentSlot();
  if (!slot || running) return;
  running = true;
  try {
    const pool = await poolPromise;
    await ensureScratchSchema(pool);
    if (!isLeagueOpen(await getRules(pool))) return;
    const { recordset } = await pool.request().input('slot', sql.DateTime2, slot).query(`
      SELECT DISTINCT c.RecipientMemberID AS memberId FROM dbo.tbl_LeagueScratchCards c
      WHERE c.IssuedAt <= @slot AND c.RevealedAt IS NULL AND c.ExpiresAt > SYSUTCDATETIME()
        AND NOT EXISTS (SELECT 1 FROM dbo.tbl_ScratchReminder r
          WHERE r.MemberID = c.RecipientMemberID AND r.SlotUTC = @slot AND
            (r.PushedAt IS NOT NULL OR r.LastAttempt > DATEADD(minute, -5, SYSUTCDATETIME())))`);
    for (let i = 0; i < recordset.length; i += 6) {
      await Promise.all(recordset.slice(i, i + 6).map(row =>
        remind(pool, row.memberId, slot).catch(error => console.error('Scratch reminder failed:', error.message))));
    }
  } catch (error) {
    console.error('Scratch reminder job failed:', error.message);
  } finally {
    running = false;
  }
}

function startScratchReminders() {
  void run();
  setInterval(run, minute).unref();
}

module.exports = { startScratchReminders };
