const { sql } = require('../../config/db');
const { notifyMember } = require('../notifications/memberNotification');

async function getScratchMemberName(pool, memberId) {
  try {
    const result = await pool.request()
      .input('MemberID', sql.Decimal(18, 0), memberId)
      .query('SELECT MemberName FROM dbo.tbl_MemberMaster WHERE MemberID = @MemberID;');
    return String(result.recordset[0]?.MemberName || '').trim() || 'A member';
  } catch (error) {
    console.error('Scratch card member name lookup failed:', error.message);
    return 'A member';
  }
}

async function notifyScratchCardIssued(pool, memberId, card) {
  const memberName = await getScratchMemberName(pool, memberId);
  return Promise.all([
    notifyMember(pool, memberId, 'Your Titan’s League card is waiting ✨',
      `Your business was approved. A reward from ${card.sponsorName} is waiting in your scratch cards.`),
    notifyMember(pool, Number(card.sponsorMemberId), 'Your offer reached a member',
      `${memberName} received your ${card.offerTitle} scratch-card offer.`),
  ]);
}

module.exports = { getScratchMemberName, notifyScratchCardIssued };
