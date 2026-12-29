const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const calls = [];
const request = () => ({
  values: {},
  input(name, _type, value) { this.values[name] = value; return this; },
  async query(query) {
    calls.push({ query, values: this.values });
    return { recordset: query.includes('AS saved') ? [{ saved: true }] : [] };
  },
});
const original = Module._load;
Module._load = function (name, parent, isMain) {
  if (name === '../../config/db') return { poolPromise: Promise.resolve({ request }),
    sql: { Decimal: () => 'decimal', NVarChar: () => 'nvarchar', VarChar: () => 'varchar', Int: 'int' } };
  if (name === '../../features/notifications/memberNotification')
    return { notifyMember: async () => ({ saved: true }) };
  return original.call(this, name, parent, isMain);
};
const controller = require('../../controllers/mobile/meetingsController');
Module._load = original;

function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}

test('Going saves Yes and excludes Face of the Day from eligible meetings', async () => {
  calls.length = 0;
  const res = response();
  await controller.markAttendance({ user: { memberId: 12, chapter: 'Anannt' },
    body: { meetingId: 8, status: 'Yes' } }, res);
  assert.equal(res.body.data.isAttending, 'Yes');
  assert.equal(calls[0].values.status, 'Yes');
  assert.match(calls[0].query, /ALL CHAPTER MEET/);
  assert.match(calls[0].query, /MONTHLY MEETING/);
  assert.doesNotMatch(calls[0].query, /FACE OF THE DAY/);
});

test('invalid attendance is rejected before touching the database', async () => {
  calls.length = 0;
  const res = response();
  await controller.markAttendance({ user: { memberId: 12, chapter: 'Anannt' },
    body: { meetingId: 8, status: 'Pending' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});
