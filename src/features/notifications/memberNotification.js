const { sql } = require('../../config/db');
const { sendPushToMember } = require('../../utils/oneSignal');

async function saveInboxNotification(pool, memberId, title, message) {
  try {
    const notification = await pool.request()
      .input('Title', sql.NVarChar(200), title)
      .input('Message', sql.NVarChar(sql.MAX), message)
      .query(`INSERT INTO dbo.tbl_Notification (NotificationType, NotificationMsg)
        OUTPUT INSERTED.NotificationID AS id
        VALUES (@Title, @Message);`);
    await pool.request()
      .input('NotificationID', sql.Int, notification.recordset[0].id)
      .input('MemberID', sql.Decimal(18, 0), memberId)
      .query(`INSERT INTO dbo.tbl_NotificationDetail
        (NotificationID, MemberID, NotificationDate, IsRead)
        VALUES (@NotificationID, @MemberID, GETDATE(), 0);`);
    return true;
  } catch (error) {
    console.error('In-app notification failed:', error);
    return false;
  }
}

async function notifyMember(pool, memberId, title, message) {
  const [push, saved] = await Promise.all([
    sendPushToMember(memberId, title, message),
    saveInboxNotification(pool, memberId, title, message),
  ]);
  return { saved, pushed: Boolean(push?.sent) };
}

async function notifyActivityApproval(pool, memberId, title, message, award) {
  if (award.isInLeague && award.score > 0) {
    const unit = award.score === 1 ? 'point' : 'points';
    message += ' You earned ' + award.score + ' Titan’s League ' + unit + '.';
  }
  const result = await notifyMember(pool, memberId, title, message);
  return result.saved || result.pushed;
}

module.exports = { notifyMember, notifyActivityApproval };
