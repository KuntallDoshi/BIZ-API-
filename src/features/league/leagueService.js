const { sql } = require('../../config/db');

const ROLES = Object.freeze(['Captain', 'Platinum', 'Gold', 'Silver']);
const DEFAULT_RULES = Object.freeze({
  startDate: '2026-12-01',
  endDate: '2026-12-31',
  o2oPoints: 50,
  businessBands: [
    { min: 500, max: 5000, points: 500 },
    { min: 5001, max: 50000, points: 1000 },
    { min: 50001, max: 250000, points: 1500 },
    { min: 250001, max: 500000, points: 2000 },
    { min: 500001, max: null, points: 5000 },
  ],
});

const ROLE_MULTIPLIERS = Object.freeze({
  Captain: { base: 1.25, max: 2 },
  Silver: { base: 1.5, max: 2 },
  Gold: { base: 2, max: 3 },
  Platinum: { base: 3, max: 5 },
});

const SEED_ROSTER = [
  ['captain-darshan', 'Captain', 'Darshan Parmar', 'Anannt'],
  ['captain-rajesh', 'Captain', 'Rajesh Thakkar', 'Aikya'],
  ['captain-siddharth', 'Captain', 'Siddharth Purohit', 'Aikya'],
  ['captain-vijay', 'Captain', 'Vijay Parmar', 'Arambh'],
  ['captain-umesh', 'Captain', 'Umesh Padhiyar', 'Aasman'],
  ['captain-esha', 'Captain', 'Esha Singh', 'Anannt'],
  ['captain-yogesh', 'Captain', 'Yogesh Khericha', 'Anannt'],
  ['platinum-jitendra', 'Platinum', 'Jitendra Gehlot', 'Anannt'],
  ['gold-neelkanth', 'Gold', 'Neelkanth Mattar', null],
  ['gold-dishit', 'Gold', 'Dishit Parekh', null],
  ['gold-ankita', 'Gold', 'Ankita Khant', null],
  ['silver-ashish', 'Silver', 'Ashish Patel', null],
  ['silver-maulik', 'Silver', 'Maulik Gandhi', null],
  ['silver-pinki', 'Silver', 'Pinki Joshi', null],
  ['silver-tejas', 'Silver', 'Tejas Malvaniya', null],
  ['silver-mayank', 'Silver', 'Dr. Mayank Trivedi', null],
];

let schemaPromise;
async function ensureLeagueSchema(pool) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await pool.request()
        .input('RulesJson', sql.NVarChar(sql.MAX), JSON.stringify(DEFAULT_RULES))
        .query(`
          IF OBJECT_ID(N'dbo.tbl_LeagueConfiguration', N'U') IS NULL
          BEGIN
            CREATE TABLE dbo.tbl_LeagueConfiguration (
              LeagueID INT NOT NULL PRIMARY KEY,
              RulesJson NVARCHAR(MAX) NOT NULL,
              UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END;
          IF NOT EXISTS (SELECT 1 FROM dbo.tbl_LeagueConfiguration WHERE LeagueID = 1)
            INSERT INTO dbo.tbl_LeagueConfiguration (LeagueID, RulesJson)
            VALUES (1, @RulesJson);
          IF OBJECT_ID(N'dbo.tbl_LeagueRoster', N'U') IS NULL
          BEGIN
            CREATE TABLE dbo.tbl_LeagueRoster (
              RosterID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
              SeedKey VARCHAR(80) NULL,
              MemberID DECIMAL(18,0) NULL,
              DisplayName NVARCHAR(200) NOT NULL,
              Chapter NVARCHAR(150) NULL,
              Role VARCHAR(30) NOT NULL,
              IsDeleted BIT NOT NULL DEFAULT 0,
              UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );
            CREATE UNIQUE INDEX UX_tbl_LeagueRoster_SeedKey
              ON dbo.tbl_LeagueRoster (SeedKey) WHERE SeedKey IS NOT NULL;
          END;
          IF COL_LENGTH(N'dbo.tbl_LeagueRoster', N'BaseMultiplier') IS NULL
            ALTER TABLE dbo.tbl_LeagueRoster ADD BaseMultiplier DECIMAL(5,2) NULL;
          IF COL_LENGTH(N'dbo.tbl_LeagueRoster', N'BoostMultiplier') IS NULL
            ALTER TABLE dbo.tbl_LeagueRoster ADD BoostMultiplier DECIMAL(5,2) NULL;
          IF COL_LENGTH(N'dbo.tbl_LeagueRoster', N'BoostDate') IS NULL
            ALTER TABLE dbo.tbl_LeagueRoster ADD BoostDate DATE NULL;
          IF OBJECT_ID(N'dbo.tbl_LeagueTeams', N'U') IS NULL
          BEGIN
            CREATE TABLE dbo.tbl_LeagueTeams (
              TeamID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
              TeamName NVARCHAR(120) NOT NULL,
              CaptainMemberID DECIMAL(18,0) NOT NULL,
              IsDeleted BIT NOT NULL DEFAULT 0,
              UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );
            CREATE UNIQUE INDEX UX_LeagueTeamName ON dbo.tbl_LeagueTeams(TeamName)
              WHERE IsDeleted = 0;
            CREATE UNIQUE INDEX UX_LeagueCaptain ON dbo.tbl_LeagueTeams(CaptainMemberID)
              WHERE IsDeleted = 0;
          END;
          IF OBJECT_ID(N'dbo.tbl_LeagueTeamMembers', N'U') IS NULL
          BEGIN
            CREATE TABLE dbo.tbl_LeagueTeamMembers (
              MemberID DECIMAL(18,0) NOT NULL PRIMARY KEY,
              TeamID INT NOT NULL REFERENCES dbo.tbl_LeagueTeams(TeamID)
            );
            CREATE INDEX IX_LeagueTeamMembers_TeamID ON dbo.tbl_LeagueTeamMembers(TeamID);
          END;
          IF OBJECT_ID(N'dbo.tbl_LeagueCaptainDayMembers', N'U') IS NULL
          BEGIN
            CREATE TABLE dbo.tbl_LeagueCaptainDayMembers (
              CaptainDate DATE NOT NULL,
              MemberID DECIMAL(18,0) NOT NULL,
              UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              CONSTRAINT PK_LeagueCaptainDayMembers PRIMARY KEY (CaptainDate, MemberID)
            );
          END;
        `);
      for (let i = 0; i < SEED_ROSTER.length; i++) {
        const [seedKey, role, name, chapter] = SEED_ROSTER[i];
        await pool.request()
          .input('SeedKey', sql.VarChar(80), seedKey)
          .input('Role', sql.VarChar(30), role)
          .input('DisplayName', sql.NVarChar(200), name)
          .input('Chapter', sql.NVarChar(150), chapter)
          .query(`
            IF NOT EXISTS (SELECT 1 FROM dbo.tbl_LeagueRoster WHERE SeedKey = @SeedKey)
              INSERT INTO dbo.tbl_LeagueRoster
                (SeedKey, Role, DisplayName, Chapter)
              VALUES (@SeedKey, @Role, @DisplayName, @Chapter);
          `);
      }
      await pool.request().query(`
        UPDATE dbo.tbl_LeagueRoster SET IsDeleted = 1,
          UpdatedAt = SYSUTCDATETIME()
        WHERE Role = 'Supported By' AND IsDeleted = 0;
        UPDATE dbo.tbl_LeagueRoster SET BaseMultiplier = CASE Role
          WHEN 'Captain' THEN 1.25 WHEN 'Silver' THEN 1.50
          WHEN 'Gold' THEN 2.00 WHEN 'Platinum' THEN 3.00 ELSE 1.00 END
        WHERE BaseMultiplier IS NULL;
      `);
      // Link supplied names only where exactly one active member matches.
      await pool.request().query(`
        ;WITH Matches AS (
          SELECT r.RosterID, m.MemberID,
            COUNT(*) OVER (PARTITION BY r.RosterID) AS MatchCount
          FROM dbo.tbl_LeagueRoster r
          JOIN dbo.tbl_MemberMaster m
            ON UPPER(LTRIM(RTRIM(m.MemberName))) = UPPER(LTRIM(RTRIM(r.DisplayName)))
           AND (r.Chapter IS NULL OR
                UPPER(LTRIM(RTRIM(m.Chapter))) = UPPER(LTRIM(RTRIM(r.Chapter))))
          WHERE r.MemberID IS NULL AND r.IsDeleted = 0
            AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(m.IsActive, ''),
              CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES', '1', 'TRUE')
        )
        UPDATE r SET MemberID = match.MemberID,
          Chapter = m.Chapter, DisplayName = m.MemberName,
          UpdatedAt = SYSUTCDATETIME()
        FROM dbo.tbl_LeagueRoster r
        JOIN Matches match ON match.RosterID = r.RosterID AND match.MatchCount = 1
        JOIN dbo.tbl_MemberMaster m ON m.MemberID = match.MemberID;
      `);
    })().catch(error => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function leagueToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function leagueEventDate(value) {
  if (typeof value === 'string' && validDate(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid league activity date.');
  return leagueToday(date);
}

function nextLeagueDay(now = new Date()) {
  const date = new Date(`${leagueToday(now)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function isLeagueOpen(rules, now = new Date()) {
  const today = leagueToday(now);
  return today >= rules.startDate && today <= rules.endDate;
}

function validateRosterMultiplier(role, base, boost, boostDate) {
  const range = ROLE_MULTIPLIERS[role];
  if (!range) throw new Error('Choose a valid league role.');
  const baseMultiplier = base === undefined || base === null || base === '' ? range.base : Number(base);
  const boostMultiplier = boost === undefined || boost === null || boost === '' ? null : Number(boost);
  const date = boostDate || null;
  const validNumber = value => Number.isFinite(value) &&
    Math.abs(Math.round(value * 100) - value * 100) < 0.000001;
  if (!validNumber(baseMultiplier) || baseMultiplier < range.base || baseMultiplier > range.max)
    throw new Error(`${role} multiplier must be ${range.base}× to ${range.max}×.`);
  if ((boostMultiplier === null) !== (date === null))
    throw new Error('Set both a boost date and boost multiplier, or leave both blank.');
  if (date && (!validDate(date) || !validNumber(boostMultiplier) ||
      boostMultiplier <= baseMultiplier || boostMultiplier > range.max))
    throw new Error(`One-day boost must exceed ${baseMultiplier}× and be at most ${range.max}× on a valid date.`);
  return { baseMultiplier, boostMultiplier, boostDate: date };
}

function validateRules(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Point rules are required.');
  const rules = {
    startDate: raw.startDate,
    endDate: raw.endDate,
    // Core O2O points are fixed; a saved or submitted value cannot change them.
    o2oPoints: 50,
    businessBands: raw.businessBands,
  };
  if (!validDate(rules.startDate) || !validDate(rules.endDate) ||
      rules.endDate < rules.startDate)
    throw new Error('Enter a valid league start and end date.');
  if (!Array.isArray(rules.businessBands) || rules.businessBands.length < 1 ||
      rules.businessBands.length > 20)
    throw new Error('Add between 1 and 20 business amount bands.');
  let previousMax = -1;
  rules.businessBands = rules.businessBands.map((band, index) => {
    const min = Number(band.min);
    const max = band.max === null || band.max === '' ? null : Number(band.max);
    const points = Number(band.points);
    if (!Number.isSafeInteger(min) || min < 0 || min > 1000000000 ||
        (max !== null && (!Number.isSafeInteger(max) || max < min || max > 1000000000)) ||
        !Number.isSafeInteger(points) || points < 0 || points > 1000000 ||
        min <= previousMax || (index > 0 && min !== previousMax + 1) ||
        (max === null && index !== rules.businessBands.length - 1))
      throw new Error('Business amount bands must be ordered, continuous, and end with an open range.');
    previousMax = max === null ? Infinity : max;
    return { min, max, points };
  });
  if (rules.businessBands.at(-1).max !== null)
    throw new Error('The final business band must have no maximum.');
  return rules;
}

function calculateAward(rules, roles, event) {
  const date = leagueEventDate(event.date);
  const inLeague = date >= rules.startDate && date <= rules.endDate;
  if (!inLeague) return { isInLeague: false, points: 0, multiplyBy: 1, score: 0 };
  let points = 0;
  if (event.type === 'o2o') {
    points = event.sponsorInvolved === true ? 200
      : event.fromTeamId != null && event.toTeamId != null &&
        Number(event.fromTeamId) !== Number(event.toTeamId) ? 100 : 50;
  }
  else if (event.type === 'business' || event.type === 'referral') {
    const amount = Number(event.amount);
    const band = rules.businessBands.find(item =>
      Number.isFinite(amount) && amount >= item.min &&
      (item.max === null || amount <= item.max));
    points = band?.points || 0;
  } else throw new Error('Unknown league event type.');
  const boostDate = event.boostDate ? leagueEventDate(event.boostDate) : date;
  const multiplyBy = event.type === 'o2o' ? 1 : event.captainDay === true ? 2 : Math.max(1, ...roles.map(entry => {
    const role = typeof entry === 'string' ? entry : entry.role;
    const base = typeof entry === 'string' ? ROLE_MULTIPLIERS[role]?.base : Number(entry.baseMultiplier);
    const boost = typeof entry === 'string' ? null : Number(entry.boostMultiplier);
    return entry.boostDate === boostDate && Number.isFinite(boost) && boost > base
      ? boost : base || 1;
  }));
  return { isInLeague: true, points, multiplyBy, score: Math.round(points * multiplyBy) };
}

async function getRules(pool, { configured = false } = {}) {
  await ensureLeagueSchema(pool);
  const result = await pool.request().query(
    'SELECT RulesJson FROM dbo.tbl_LeagueConfiguration WHERE LeagueID = 1');
  const stored = JSON.parse(result.recordset[0].RulesJson);
  if (!stored.endDate) {
    const start = validDate(stored.startDate) ? stored.startDate : DEFAULT_RULES.startDate;
    const end = new Date(`${start}T00:00:00Z`);
    end.setUTCMonth(end.getUTCMonth() + 1);
    end.setUTCDate(end.getUTCDate() - 1);
    stored.endDate = end.toISOString().slice(0, 10);
  }
  // Migrate only the prior default split; retain any custom amount bands.
  const bands = stored.businessBands;
  if (Array.isArray(bands) && bands.length === 5 &&
      Number(bands[3].min) === 250001 && Number(bands[3].max) === 499999 &&
      Number(bands[3].points) === 2000 && Number(bands[4].min) === 500000 &&
      bands[4].max === null && Number(bands[4].points) === 5000) {
    bands[3].max = 500000;
    bands[4].min = 500001;
  }
  const rules = validateRules(stored);
  if (JSON.stringify(rules) !== JSON.stringify(stored)) {
    await pool.request().input('RulesJson', sql.NVarChar(sql.MAX), JSON.stringify(rules))
      .query(`UPDATE dbo.tbl_LeagueConfiguration SET RulesJson = @RulesJson,
        UpdatedAt = SYSUTCDATETIME() WHERE LeagueID = 1`);
  }
  if (!configured && process.env.NODE_ENV === 'development' && process.env.LEAGUE_DEMO_START) {
    const startDate = process.env.LEAGUE_DEMO_START;
    const end = new Date(startDate + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() + 7);
    return { ...rules, startDate, endDate: end.toISOString().slice(0, 10), localDemo: true };
  }
  return rules;
}

async function getTeams(pool) {
  await ensureLeagueSchema(pool);
  const result = await pool.request().query(`
    SELECT t.TeamID AS id, t.TeamName AS name,
      t.CaptainMemberID AS captainMemberId, c.MemberName AS captainName,
      m.MemberID AS memberId, p.MemberName AS memberName,
      p.Chapter AS memberChapter
    FROM dbo.tbl_LeagueTeams t
    LEFT JOIN dbo.tbl_MemberMaster c ON c.MemberID = t.CaptainMemberID
    LEFT JOIN dbo.tbl_LeagueTeamMembers m ON m.TeamID = t.TeamID
    LEFT JOIN dbo.tbl_MemberMaster p ON p.MemberID = m.MemberID
    WHERE t.IsDeleted = 0
    ORDER BY t.TeamName, p.MemberName`);
  const teams = new Map();
  for (const row of result.recordset) {
    if (!teams.has(row.id)) teams.set(row.id, {
      id: row.id, name: row.name, captainMemberId: row.captainMemberId,
      captainName: row.captainName, members: [],
    });
    if (row.memberId != null) teams.get(row.id).members.push({
      memberId: row.memberId, name: row.memberName, chapter: row.memberChapter,
    });
  }
  return [...teams.values()];
}

async function getLeagueAward(pool, memberId, event) {
  const rules = await getRules(pool);
  if (!isLeagueOpen(rules))
    return { isInLeague: false, points: 0, multiplyBy: 1, score: 0 };
  if (event.type === 'o2o') {
    const recipientId = Number(event.recipientMemberId);
    if (!Number.isSafeInteger(recipientId) || recipientId <= 0)
      throw new Error('O2O recipient is required for league scoring.');
    const context = await pool.request()
      .input('FromID', sql.Decimal(18, 0), memberId)
      .input('ToID', sql.Decimal(18, 0), recipientId)
      .query(`SELECT
        (SELECT TeamID FROM dbo.tbl_LeagueTeamMembers WHERE MemberID = @FromID) AS fromTeamId,
        (SELECT TeamID FROM dbo.tbl_LeagueTeamMembers WHERE MemberID = @ToID) AS toTeamId,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.tbl_LeagueRoster
          WHERE MemberID IN (@FromID, @ToID) AND IsDeleted = 0
            AND Role IN ('Platinum','Gold','Silver')) THEN 1 ELSE 0 END AS sponsorInvolved`);
    const details = context.recordset[0];
    return calculateAward(rules, [], { ...event,
      fromTeamId: details.fromTeamId, toTeamId: details.toTeamId,
      sponsorInvolved: details.sponsorInvolved === true || details.sponsorInvolved === 1 });
  }
  const recipientId = Number(event.recipientMemberId);
  if (!Number.isSafeInteger(recipientId) || recipientId <= 0)
    throw new Error('Business recipient is required for league scoring.');
  const result = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), recipientId)
    .input('CaptainDate', sql.Date, new Date(`${leagueEventDate(event.boostDate || event.date)}T00:00:00Z`))
    .query(`SELECT Role AS role, BaseMultiplier AS baseMultiplier,
      BoostMultiplier AS boostMultiplier, CONVERT(VARCHAR(10), BoostDate, 23) AS boostDate
      FROM dbo.tbl_LeagueRoster
      WHERE MemberID = @MemberID AND IsDeleted = 0
        AND Role IN ('Captain','Platinum','Gold','Silver');
      SELECT 1 AS isCaptainDay FROM dbo.tbl_LeagueCaptainDayMembers
      WHERE CaptainDate = @CaptainDate AND MemberID = @MemberID;`);
  return calculateAward(rules, result.recordsets[0], {
    ...event, captainDay: result.recordsets[1].length > 0,
  });
}

module.exports = {
  ROLES, DEFAULT_RULES, ROLE_MULTIPLIERS, ensureLeagueSchema, validateRules,
  validateRosterMultiplier, leagueToday, nextLeagueDay, validDate, isLeagueOpen,
  calculateAward, getRules, getTeams, getLeagueAward,
};
