const { poolPromise, sql } = require('../../config/db');
const { notifyMember } = require('../notifications/memberNotification');

let running = false;

async function runMeetingReminders() {
  if (running) return;
  running = true;
  try {
    const indiaHour = new Date(Date.now() + 330 * 60 * 1000).getUTCHours();
    if (indiaHour < 9) return;
    const pool = await poolPromise;
    await pool.request().query(`
      IF OBJECT_ID(N'dbo.tbl_MeetingReminderLog', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.tbl_MeetingReminderLog (
          MeetingID INT NOT NULL,
          MemberID DECIMAL(18,0) NOT NULL,
          MeetingDate DATE NOT NULL,
          ClaimedAt DATETIME2 NULL,
          SentAt DATETIME2 NULL,
          CONSTRAINT PK_MeetingReminderLog PRIMARY KEY (MeetingID, MemberID, MeetingDate)
        );
      END;
    `);
    await pool.request().query(`
      INSERT INTO dbo.tbl_MeetingReminderLog (MeetingID, MemberID, MeetingDate)
      SELECT DISTINCT m.MeetingID, a.MemberID, CAST(m.MeetingDate AS DATE)
      FROM dbo.tbl_MeetingMaster m
      JOIN dbo.tbl_MemberAttendance a ON a.AttendanceTypeID = m.MeetingID
        AND a.AttendanceType = 'Meeting'
      WHERE CAST(m.MeetingDate AS DATE) = DATEADD(day, 1,
        CAST(DATEADD(minute, 330, SYSUTCDATETIME()) AS DATE))
        AND UPPER(LTRIM(RTRIM(m.MeetingType))) IN
          ('MEETING', 'MONTHLY MEETING', 'ALL CHAPTER MEET', 'ALL CHAPTER MEETING')
        AND UPPER(LTRIM(RTRIM(ISNULL(a.IsAttending, '')))) IN ('YES','1','TRUE','GOING')
        AND NOT EXISTS (SELECT 1 FROM dbo.tbl_MeetingReminderLog r WITH (UPDLOCK, HOLDLOCK)
          WHERE r.MeetingID = m.MeetingID AND r.MemberID = a.MemberID
            AND r.MeetingDate = CAST(m.MeetingDate AS DATE));
    `);
    const claimed = await pool.request().query(`
      UPDATE TOP (100) r
      SET ClaimedAt = SYSUTCDATETIME()
      OUTPUT INSERTED.MeetingID AS meetingId, INSERTED.MemberID AS memberId,
        CONVERT(VARCHAR(10), INSERTED.MeetingDate, 23) AS meetingDate
      FROM dbo.tbl_MeetingReminderLog r WITH (UPDLOCK, READPAST)
      WHERE r.SentAt IS NULL
        AND (r.ClaimedAt IS NULL OR r.ClaimedAt < DATEADD(minute, -10, SYSUTCDATETIME()))
        AND r.MeetingDate = DATEADD(day, 1,
          CAST(DATEADD(minute, 330, SYSUTCDATETIME()) AS DATE))
        AND EXISTS (SELECT 1 FROM dbo.tbl_MemberAttendance a
          WHERE a.AttendanceTypeID = r.MeetingID AND a.MemberID = r.MemberID
            AND a.AttendanceType = 'Meeting'
            AND UPPER(LTRIM(RTRIM(ISNULL(a.IsAttending, '')))) IN ('YES','1','TRUE','GOING'));
    `);
    for (const row of claimed.recordset) {
      const result = await notifyMember(pool, Number(row.memberId),
        'Your meeting is tomorrow',
        'You marked Going. Open the app for the meeting time and venue.');
      await pool.request()
        .input('MeetingID', sql.Int, row.meetingId)
        .input('MemberID', sql.Decimal(18, 0), row.memberId)
        .input('MeetingDate', sql.Date, new Date(`${row.meetingDate}T00:00:00Z`))
        .input('Sent', sql.Bit, Boolean(result?.saved || result?.pushed))
        .query(`UPDATE dbo.tbl_MeetingReminderLog
          SET SentAt = CASE WHEN @Sent = 1 THEN SYSUTCDATETIME() ELSE NULL END,
            ClaimedAt = CASE WHEN @Sent = 1 THEN ClaimedAt ELSE NULL END
          WHERE MeetingID = @MeetingID AND MemberID = @MemberID
            AND MeetingDate = @MeetingDate;`);
    }
  } catch (error) {
    console.error('Meeting reminder job failed:', error);
  } finally {
    running = false;
  }
}

function startMeetingReminders() {
  const timer = setInterval(runMeetingReminders, 15 * 60 * 1000);
  timer.unref();
  setTimeout(runMeetingReminders, 5000).unref();
}

module.exports = { runMeetingReminders, startMeetingReminders };
