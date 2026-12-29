const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
const fakeSql = {
  Decimal: () => 'Decimal', BigInt: 'BigInt', Bit: 'Bit', Date: 'Date',
  Request: class {
    constructor(transaction) { this.transaction = transaction; this.values = {}; }
    input(name, _type, value) { this.values[name] = value; return this; }
    async query(query) {
      this.transaction.calls.push({ query, values: this.values });
      return { recordset: [{ cardId: 41, recipientMemberId: 12,
        sponsorMemberId: 33, sponsorName: 'Other sponsor', offerTitle: '20% off' }] };
    }
  },
};
Module._load = function (request, parent, isMain) {
  if (request === '../../config/db') return { sql: fakeSql };
  if (request === '../league/leagueService') return { ensureLeagueSchema: async () => {} };
  return originalLoad.call(this, request, parent, isMain);
};
const { validateOffer, issueCardForApproval, reserveClaimedCard,
  redeemReservedCard } = require('./scratchService');
Module._load = originalLoad;

test('offer input requires one valid sponsor and complete text', () => {
  assert.deepEqual(validateOffer({ sponsorMemberId: '22', title: '20% off',
    description: 'Use on your next service.', isActive: false }),
  { sponsorMemberId: 22, title: '20% off',
    description: 'Use on your next service.', isActive: false });
  assert.throws(() => validateOffer({ sponsorMemberId: 0, title: 'Offer',
    description: 'Some details.' }), /Select a sponsor/);
  assert.throws(() => validateOffer({ sponsorMemberId: 22, title: 'Hi',
    description: 'Some details.' }), /title/);
});

test('cards are issued only in the league and carry the business and member IDs', async () => {
  const transaction = { calls: [] };
  assert.deepEqual(await issueCardForApproval(transaction, {
    businessId: 500, recipientMemberId: 12, sponsorMemberId: 22,
    amount: 1000, isInLeague: false,
  }), null);
  const approval = {
    businessId: 501, recipientMemberId: 12, sponsorMemberId: 22,
    isInLeague: true, leagueEndDate: '2026-12-31',
  };
  assert.equal(await issueCardForApproval(transaction, { ...approval, amount: 500.99 }), null);
  assert.equal(await issueCardForApproval(transaction, {
    ...approval, amount: 501, sponsorMemberId: approval.recipientMemberId,
  }), null);
  assert.equal(transaction.calls.length, 0);
  assert.deepEqual(await issueCardForApproval(transaction, {
    ...approval, amount: 501,
  }), { cardId: 41, recipientMemberId: 12, sponsorMemberId: 33,
    sponsorName: 'Other sponsor', offerTitle: '20% off' });
  assert.equal(transaction.calls[0].values.BusinessID, 501);
  assert.equal(transaction.calls[0].values.RecipientMemberID, 12);
  assert.equal(transaction.calls[0].values.BusinessSponsorID, 22);
  assert.equal(transaction.calls[0].values.LeagueEndDate.toISOString().slice(0, 10), '2026-12-31');
  assert.match(transaction.calls[0].query, /DATEADD\(day, 7/);
  assert.match(transaction.calls[0].query, /o\.SponsorMemberID <> @BusinessSponsorID/);
  assert.match(transaction.calls[0].query, /o\.SponsorMemberID <> @RecipientMemberID/);
  assert.doesNotMatch(transaction.calls[0].query, /\.MemberID = @BusinessSponsorID|\.MemberID = @RecipientMemberID/);
  assert.match(transaction.calls[0].query, /ORDER BY history\.lastCardId ASC/);
  assert.match(transaction.calls[0].query, /SourceBusinessID = @BusinessID/);
  assert.equal((await issueCardForApproval(transaction, { ...approval, amount: 1000 })).cardId, 41);
});

test('claimed rewards reserve for a business and redeem after approval', async () => {
  const transaction = { calls: [] };
  assert.equal(await reserveClaimedCard(transaction, {
    cardId: 41, recipientMemberId: 12, sponsorMemberId: 22, businessId: 502,
  }), true);
  assert.equal(transaction.calls[0].values.BusinessID, 502);
  const redeemed = await redeemReservedCard(transaction, 502);
  assert.equal(redeemed.cardId, 41);
  assert.match(transaction.calls[1].query, /RedemptionBusinessID = @BusinessID/);
});
