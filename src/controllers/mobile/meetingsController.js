const { poolPromise, sql } = require('../../config/db');
const { notifyMember } = require('../../features/notifications/memberNotification');
const { getRules, isLeagueOpen } = require('../../features/league/leagueService');

const meetingTypes = `UPPER(LTRIM(RTRIM(m.MeetingType))) IN
  ('MEETING', 'MONTHLY MEETING', 'ALL CHAPTER MEET', 'ALL CHAPTER MEETING')`;
const chapterMatch = `(
  UPPER(LTRIM(RTRIM(ISNULL(m.Chapter, '')))) = UPPER(LTRIM(RTRIM(@chapter)))
  OR UPPER(LTRIM(RTRIM(ISNULL(m.Chapter, ''))))
    IN ('ALL CHAPTER MEET', 'ALL CHAPTER MEETING')
)`;

exports.getMeetings = async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request()
      .input('memberId', sql.Decimal(18, 0), Number(req.user.memberId))
      .input('chapter', sql.NVarChar(150), String(req.user.chapter || '').trim())
      .query(`
        SELECT m.MeetingID AS meetingId, m.MeetingType AS meetingType,
          m.Chapter AS chapter,
          CONVERT(VARCHAR(10), m.MeetingDate, 23) AS meetingDate,
          ISNULL(CAST(m.MeetingTime AS VARCHAR(50)), '') AS meetingTime,
          m.Venue AS venue, m.Description AS description,
          CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(a.IsAttending, ''))))
            IN ('YES', '1', 'TRUE', 'GOING') THEN 'Yes'
            WHEN UPPER(LTRIM(RTRIM(ISNULL(a.IsAttending, ''))))
            IN ('NO', '0', 'FALSE', 'NOT GOING') THEN 'No'
            ELSE 'Pending' END AS isAttending,
          CASE WHEN CAST(m.MeetingDate AS DATE) >= CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)
            THEN 1 ELSE 0 END AS isUpcoming
        FROM dbo.tbl_MeetingMaster m
        OUTER APPLY (SELECT TOP 1 a.IsAttending FROM dbo.tbl_MemberAttendance a
          WHERE a.AttendanceTypeID = m.MeetingID AND a.MemberID = @memberId
            AND a.AttendanceType = 'Meeting'
          ORDER BY a.CreatedDate DESC) a
        WHERE ${meetingTypes} AND ${chapterMatch}
        ORDER BY m.MeetingDate ASC, m.MeetingID ASC;
      `);
    const upcoming = result.recordset.filter(row => row.isUpcoming).map(({ isUpcoming, ...row }) => row);
    const past = result.recordset.filter(row => !row.isUpcoming).map(({ isUpcoming, ...row }) => row);
    past.reverse();
    res.json({ success: true, data: { upcoming, past } });
  } catch (error) {
    console.error('Get meetings error:', error);
    res.status(500).json({ success: false, message: 'Could not load meetings.' });
  }
};

exports.markAttendance = async (req, res) => {
  const meetingId = Number(req.body?.meetingId);
  const raw = String(req.body?.status ?? req.body?.isAttending ?? '').trim().toLowerCase();
  const status = ['yes', 'true', '1', 'going'].includes(raw) ? 'Yes'
    : ['no', 'false', '0', 'not going'].includes(raw) ? 'No' : null;
  if (!Number.isSafeInteger(meetingId) || meetingId <= 0 || !status)
    return res.status(400).json({ success: false, message: 'Choose Going or Not Going for a valid meeting.' });
  try {
    const memberId = Number(req.user.memberId);
    const pool = await poolPromise;
    const leagueRules = await getRules(pool);
    const leagueOpen = isLeagueOpen(leagueRules);
    const request = pool.request()
      .input('meetingId', sql.Int, meetingId)
      .input('memberId', sql.Decimal(18, 0), memberId)
      .input('chapter', sql.NVarChar(150), String(req.user.chapter || '').trim())
      .input('status', sql.VarChar(3), status)
      .input('leagueOpen', sql.Bit, leagueOpen)
      .input('leagueStart', sql.Date, leagueRules.startDate)
      .input('leagueEnd', sql.Date, leagueRules.endDate);
    const result = await request.query(`
      IF NOT EXISTS (SELECT 1 FROM dbo.tbl_MeetingMaster m
        WHERE m.MeetingID = @meetingId AND ${meetingTypes} AND ${chapterMatch}
          AND CAST(m.MeetingDate AS DATE) >= CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE))
        SELECT CAST(0 AS BIT) AS saved;
      ELSE BEGIN
        BEGIN TRY
          BEGIN TRANSACTION;

          DECLARE @leaguePoints INT = 0;
          IF @status = 'Yes' AND @leagueOpen = 1 AND EXISTS (
            SELECT 1 FROM dbo.tbl_MeetingMaster m
            WHERE m.MeetingID = @meetingId
              AND CAST(m.MeetingDate AS DATE) >= @leagueStart
              AND CAST(m.MeetingDate AS DATE) <= @leagueEnd
          )
            SET @leaguePoints = 500;

          DECLARE @attendanceId BIGINT;
          SELECT TOP (1) @attendanceId = a.AttendanceID
          FROM dbo.tbl_MemberAttendance a WITH (UPDLOCK, HOLDLOCK)
          WHERE a.AttendanceTypeID = @meetingId AND a.MemberID = @memberId
            AND a.AttendanceType = 'Meeting'
          ORDER BY a.CreatedDate DESC, a.AttendanceID DESC;

          IF @attendanceId IS NULL
            INSERT INTO dbo.tbl_MemberAttendance
              (AttendanceTypeID, MemberID, AttendanceType, IsAttending, CreatedDate, LeaguePoints)
            VALUES (@meetingId, @memberId, 'Meeting', @status, GETDATE(), @leaguePoints);
          ELSE
            UPDATE dbo.tbl_MemberAttendance WITH (UPDLOCK, HOLDLOCK)
            SET IsAttending = @status,
                LeaguePoints = CASE WHEN AttendanceID = @attendanceId THEN @leaguePoints ELSE 0 END,
                CreatedDate = CASE WHEN AttendanceID = @attendanceId THEN GETDATE() ELSE CreatedDate END
            WHERE AttendanceTypeID = @meetingId AND MemberID = @memberId
              AND AttendanceType = 'Meeting';

          COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
          IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
          THROW;
        END CATCH;
        SELECT CAST(1 AS BIT) AS saved, @leaguePoints AS leaguePoints;
      END;
    `);
    if (!result.recordset?.[0]?.saved)
      return res.status(404).json({ success: false, message: 'This meeting is unavailable to your chapter.' });
    const leaguePoints = Number(result.recordset[0].leaguePoints) || 0;
    res.json({ success: true, message: 'Attendance saved.', data: { isAttending: status, leaguePoints } });
    void notifyMember(pool, memberId,
      status === 'Yes' ? 'Meeting attendance confirmed' : 'Meeting attendance updated',
      status === 'Yes'
        ? `${leaguePoints ? 'You earned 500 league points. ' : ''}You are going. We will remind you the day before.`
        : 'You are marked as not going.');
  } catch (error) {
    console.error('Mark attendance error:', error);
    if (!res.headersSent) res.status(500).json({ success: false, message: 'Could not save attendance.' });
  }
};
