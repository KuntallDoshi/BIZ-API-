const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// These tests exercise rule calculation without opening a database connection.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../../config/db') return { sql: {} };
  return originalLoad.call(this, request, parent, isMain);
};
const { ROLES, DEFAULT_RULES, validateRules, validateRosterMultiplier,
  calculateAward, isLeagueOpen } = require('./leagueService');

test('league opens and closes at midnight in India', () => {
  assert.equal(isLeagueOpen(DEFAULT_RULES, new Date('2026-11-30T18:29:59Z')), false);
  assert.equal(isLeagueOpen(DEFAULT_RULES, new Date('2026-11-30T18:30:00Z')), true);
  assert.equal(isLeagueOpen(DEFAULT_RULES, new Date('2026-12-31T18:29:59Z')), true);
  assert.equal(isLeagueOpen(DEFAULT_RULES, new Date('2026-12-31T18:30:00Z')), false);
  assert.throws(() => validateRules({ ...DEFAULT_RULES, endDate: null }), /valid league start and end date/);
});

test('Supported By is no longer a league role', () => {
  assert.equal(ROLES.includes('Supported By'), false);
  assert.throws(() => validateRosterMultiplier('Supported By', 1, null, null),
    /valid league role/);
});
Module._load = originalLoad;

test('reference amount bands are inclusive and do not overlap', () => {
  const cases = [
    [499, 0], [500, 500], [5000, 500], [5001, 1000],
    [50000, 1000], [50001, 1500], [250000, 1500],
    [250001, 2000], [499999, 2000], [500000, 2000], [500001, 5000],
  ];
  for (const [amount, points] of cases) {
    assert.equal(calculateAward(DEFAULT_RULES, [], {
      date: '2026-12-01', type: 'business', amount,
    }).points, points);
  }
});

test('business recipient multiplier uses the highest linked role', () => {
  const event = { date: '2026-12-02', type: 'business', amount: 10000 };
  assert.deepEqual(calculateAward(DEFAULT_RULES, ['Captain'], event),
    { isInLeague: true, points: 1000, multiplyBy: 1.25, score: 1250 });
  assert.equal(calculateAward(DEFAULT_RULES, ['Captain', 'Gold'], event).score, 2000);
  assert.equal(calculateAward(DEFAULT_RULES, ['Platinum'], event).score, 3000);
  assert.equal(calculateAward(DEFAULT_RULES, ['Silver'], event).score, 1500);
});

test('one-day recipient boost applies to entries on its date and reverts the next day', () => {
  const captain = [{ role: 'Captain', baseMultiplier: 1.25, boostMultiplier: 2,
    boostDate: '2026-12-10' }];
  const event = { date: '2026-12-10', boostDate: '2026-12-10', type: 'business', amount: 10000 };
  assert.equal(calculateAward(DEFAULT_RULES, captain, event).score, 2000);
  assert.equal(calculateAward(DEFAULT_RULES, captain,
    { ...event, date: '2026-12-11', boostDate: '2026-12-11' }).score, 1250);
  assert.equal(calculateAward(DEFAULT_RULES, captain,
    { ...event, boostDate: '2026-12-09' }).score, 1250);
  assert.deepEqual(validateRosterMultiplier('Silver', 1.5, 2, '2026-12-10'),
    { baseMultiplier: 1.5, boostMultiplier: 2, boostDate: '2026-12-10' });
  assert.throws(() => validateRosterMultiplier('Silver', 1.25, null, null), /1.5× to 2×/);
  assert.throws(() => validateRosterMultiplier('Gold', 2, 3.5, '2026-12-10'), /at most 3×/);
});

test('O2O always earns 50 base points inside the league window', () => {
  assert.equal(calculateAward(DEFAULT_RULES, [],
    { date: '2026-11-30', type: 'o2o' }).score, 0);
  assert.equal(calculateAward(DEFAULT_RULES, [],
    { date: '2026-12-01', type: 'o2o' }).points, 50);
  assert.equal(calculateAward(DEFAULT_RULES, ['Captain'],
    { date: '2026-12-01', type: 'o2o' }).score, 50);
  const legacyRules = { ...DEFAULT_RULES, o2oPoints: 999 };
  assert.equal(calculateAward(legacyRules, [],
    { date: '2026-12-01', type: 'o2o' }).points, 50);
  assert.throws(() => calculateAward(DEFAULT_RULES, [],
    { date: '2026-12-01', type: 'visitor' }), /Unknown league event type/);
});

test('O2O team and sponsor rules use fixed final scores', () => {
  const event = { date: '2026-12-01', type: 'o2o', fromTeamId: 1, toTeamId: 1 };
  assert.equal(calculateAward(DEFAULT_RULES, [], event).score, 50);
  assert.equal(calculateAward(DEFAULT_RULES, [], { ...event, toTeamId: 2 }).score, 100);
  assert.equal(calculateAward(DEFAULT_RULES, [], { ...event, sponsorInvolved: true }).score, 200);
  assert.equal(calculateAward(DEFAULT_RULES, [], { ...event, toTeamId: 2, sponsorInvolved: true }).score, 200);
  assert.equal(calculateAward(DEFAULT_RULES, [], { ...event, toTeamId: null }).score, 50);
});

test('admin rules reject overlapping amount bands', () => {
  const rules = structuredClone(DEFAULT_RULES);
  rules.businessBands[1].min = 5000;
  assert.throws(() => validateRules(rules), /ordered, continuous/);
  assert.deepEqual(validateRules(structuredClone(DEFAULT_RULES)), DEFAULT_RULES);
});

test('old or submitted core-point fields cannot alter the fixed O2O rule', () => {
  const submitted = {
    ...structuredClone(DEFAULT_RULES),
    o2oPoints: 999,
    visitorPoints: 1000,
    inductionPoints: 10000,
  };
  const saved = validateRules(submitted);
  assert.equal(saved.o2oPoints, 50);
  assert.equal('visitorPoints' in saved, false);
  assert.equal('inductionPoints' in saved, false);
});
