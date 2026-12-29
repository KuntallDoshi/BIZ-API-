const express = require('express');
const crypto = require('crypto');
const { poolPromise, sql } = require('../../config/db');
const {
  ROLES, ensureLeagueSchema, validateRules, validateRosterMultiplier,
  getRules, getTeams, getLeagueAward, isLeagueOpen, leagueToday, nextLeagueDay, validDate,
} = require('./leagueService');

const router = express.Router();

function requireLeagueAdmin(req, res, next) {
  const expected = process.env.LEAGUE_ADMIN_KEY;
  if (!expected || expected.length < 16)
    return res.status(503).json({ success: false, message: 'Set LEAGUE_ADMIN_KEY to a secret of at least 16 characters.' });
  const supplied = req.get('x-league-admin-key') || '';
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b))
    return res.status(401).json({ success: false, message: 'Invalid league admin key.' });
  next();
}

function route(handler) {
  return async (req, res) => {
    try {
      const pool = await poolPromise;
      if (!pool) throw new Error('Database is unavailable.');
      await ensureLeagueSchema(pool);
      await handler(req, res, pool);
    } catch (error) {
      console.error('League API error:', error);
      if (!res.headersSent)
        res.status(500).json({ success: false, message: 'League request failed. Check server logs.' });
    }
  };
}

function badRequest(res, message) {
  return res.status(400).json({ success: false, message });
}

router.get('/public', route(async (_req, res, pool) => {
  const rules = await getRules(pool);
  const result = await pool.request().query(`
    SELECT DisplayName AS name, Chapter AS chapter, Role AS role,
      BaseMultiplier AS baseMultiplier,
      BoostMultiplier AS boostMultiplier, CONVERT(VARCHAR(10), BoostDate, 23) AS boostDate
    FROM dbo.tbl_LeagueRoster WHERE IsDeleted = 0
      AND Role IN ('Captain','Platinum','Gold','Silver')
    ORDER BY CASE Role WHEN 'Captain' THEN 0 WHEN 'Platinum' THEN 1
      WHEN 'Gold' THEN 2 WHEN 'Silver' THEN 3 ELSE 4 END,
      DisplayName, RosterID;
  `);
  res.json({ success: true, data: { rules, roster: result.recordset,
    teams: await getTeams(pool),
    isActive: isLeagueOpen(rules) } });
}));

router.use('/admin', requireLeagueAdmin);

router.post('/admin/verify', (_req, res) => res.json({ success: true }));

router.get('/admin/rules', route(async (_req, res, pool) => {
  res.json({ success: true, data: await getRules(pool, { configured: true }) });
}));

router.put('/admin/rules', route(async (req, res, pool) => {
  let rules;
  try { rules = validateRules(req.body); }
  catch (error) { return badRequest(res, error.message); }
  await pool.request()
    .input('RulesJson', sql.NVarChar(sql.MAX), JSON.stringify(rules))
    .query(`UPDATE dbo.tbl_LeagueConfiguration
      SET RulesJson = @RulesJson, UpdatedAt = SYSUTCDATETIME()
      WHERE LeagueID = 1`);
  res.json({ success: true, data: rules });
}));

router.get('/admin/roster', route(async (_req, res, pool) => {
  const result = await pool.request().query(`
    SELECT RosterID AS id, MemberID AS memberId, DisplayName AS name,
      Chapter AS chapter, Role AS role,
      BaseMultiplier AS baseMultiplier, BoostMultiplier AS boostMultiplier,
      CONVERT(VARCHAR(10), BoostDate, 23) AS boostDate
    FROM dbo.tbl_LeagueRoster WHERE IsDeleted = 0
      AND Role IN ('Captain','Platinum','Gold','Silver')
    ORDER BY CASE Role WHEN 'Captain' THEN 0 WHEN 'Platinum' THEN 1
      WHEN 'Gold' THEN 2 WHEN 'Silver' THEN 3 ELSE 4 END,
      DisplayName, RosterID;
  `);
  res.json({ success: true, data: result.recordset });
}));

async function captainDayCandidates(connection, date) {
  const result = await connection.request()
    .input('CaptainDate', sql.Date, new Date(`${date}T00:00:00Z`))
    .query(`WITH Candidates AS (
      SELECT CaptainMemberID AS MemberID FROM dbo.tbl_LeagueTeams
      UNION SELECT MemberID FROM dbo.tbl_LeagueRoster
        WHERE Role = 'Captain' AND MemberID IS NOT NULL
      UNION SELECT MemberID FROM dbo.tbl_LeagueCaptainDayMembers WHERE CaptainDate = @CaptainDate
    )
    SELECT m.MemberID AS memberId, m.MemberName AS name, m.Chapter AS chapter,
      CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.tbl_LeagueTeams t
        WHERE t.CaptainMemberID = m.MemberID AND t.IsDeleted = 0)
        OR EXISTS (SELECT 1 FROM dbo.tbl_LeagueRoster r
          WHERE r.MemberID = m.MemberID AND r.Role = 'Captain' AND r.IsDeleted = 0)
        THEN 1 ELSE 0 END AS BIT) AS isCurrent,
      CAST(CASE WHEN d.MemberID IS NULL THEN 0 ELSE 1 END AS BIT) AS selected
    FROM Candidates c JOIN dbo.tbl_MemberMaster m ON m.MemberID = c.MemberID
    LEFT JOIN dbo.tbl_LeagueCaptainDayMembers d
      ON d.MemberID = c.MemberID AND d.CaptainDate = @CaptainDate
    ORDER BY isCurrent DESC, m.MemberName, m.MemberID;`);
  return result.recordset;
}

router.get('/admin/captain-day', route(async (req, res, pool) => {
  const date = req.query.date || nextLeagueDay();
  if (!validDate(date)) return badRequest(res, 'Choose a valid captain day.');
  const rules = await getRules(pool, { configured: true });
  const members = await captainDayCandidates(pool, date);
  res.json({ success: true, data: { date, today: leagueToday(),
    startDate: rules.startDate, endDate: rules.endDate, members } });
}));

router.put('/admin/captain-day', route(async (req, res, pool) => {
  const date = req.body?.date;
  const submitted = req.body?.memberIds;
  if (!validDate(date) || !Array.isArray(submitted) || submitted.length > 100 ||
      submitted.some(id => !Number.isSafeInteger(Number(id)) || Number(id) <= 0))
    return badRequest(res, 'Choose a valid date and up to 100 captain members.');
  const rules = await getRules(pool, { configured: true });
  if (date < leagueToday() || date < rules.startDate || date > rules.endDate)
    return badRequest(res, 'Choose today or a future date inside the league window.');
  const ids = [...new Set(submitted.map(Number))];
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const candidates = await captainDayCandidates(transaction, date);
    const allowed = new Set(candidates.map(member => Number(member.memberId)));
    if (ids.some(id => !allowed.has(id))) {
      await transaction.rollback();
      return badRequest(res, 'Select current or former team captains from the list.');
    }
    await transaction.request().input('CaptainDate', sql.Date, new Date(`${date}T00:00:00Z`))
      .query('DELETE FROM dbo.tbl_LeagueCaptainDayMembers WHERE CaptainDate = @CaptainDate');
    if (ids.length) {
      const request = transaction.request().input('CaptainDate', sql.Date, new Date(`${date}T00:00:00Z`));
      ids.forEach((id, index) => request.input(`Member${index}`, sql.Decimal(18, 0), id));
      const values = ids.map((_, index) => `(@CaptainDate, @Member${index})`).join(',');
      await request.query(`INSERT INTO dbo.tbl_LeagueCaptainDayMembers (CaptainDate, MemberID) VALUES ${values}`);
    }
    await transaction.commit();
    res.json({ success: true, data: { date, memberCount: ids.length } });
  } catch (error) {
    if (!transaction._aborted) await transaction.rollback().catch(() => {});
    throw error;
  }
}));

router.get('/admin/teams', route(async (_req, res, pool) => {
  res.json({ success: true, data: await getTeams(pool) });
}));

router.post('/admin/teams/merge', route(async (req, res, pool) => {
  const destinationTeamId = Number(req.body?.destinationTeamId);
  const sourceTeamId = Number(req.body?.sourceTeamId);
  if (!Number.isSafeInteger(destinationTeamId) || destinationTeamId <= 0 ||
      !Number.isSafeInteger(sourceTeamId) || sourceTeamId <= 0)
    return badRequest(res, 'Choose valid destination and source teams.');
  if (destinationTeamId === sourceTeamId)
    return badRequest(res, 'Choose two different teams to merge.');

  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const lockedTeams = new Map();
    for (const teamId of [destinationTeamId, sourceTeamId].sort((a, b) => a - b)) {
      const result = await new sql.Request(transaction)
        .input('TeamID', sql.Int, teamId)
        .query(`SELECT TeamID AS id, TeamName AS name,
            CaptainMemberID AS captainMemberId
          FROM dbo.tbl_LeagueTeams WITH (UPDLOCK, HOLDLOCK)
          WHERE TeamID = @TeamID AND IsDeleted = 0`);
      if (!result.recordset.length)
        throw Object.assign(new Error('One of the selected teams is missing or retired.'),
          { status: 404 });
      lockedTeams.set(teamId, result.recordset[0]);
    }

    const destination = lockedTeams.get(destinationTeamId);
    const source = lockedTeams.get(sourceTeamId);
    const memberRows = await new sql.Request(transaction)
      .input('DestinationTeamID', sql.Int, destinationTeamId)
      .input('SourceTeamID', sql.Int, sourceTeamId)
      .input('SourceCaptainID', sql.Decimal(18, 0), source.captainMemberId)
      .query(`SELECT MemberID AS memberId, TeamID AS teamId
        FROM dbo.tbl_LeagueTeamMembers WITH (UPDLOCK, HOLDLOCK)
        WHERE TeamID IN (@DestinationTeamID, @SourceTeamID)
           OR MemberID = @SourceCaptainID
        ORDER BY TeamID, MemberID`);

    const sourceCaptainId = Number(source.captainMemberId);
    const captainMembership = memberRows.recordset.find(row =>
      Number(row.memberId) === sourceCaptainId);
    if (captainMembership && Number(captainMembership.teamId) !== sourceTeamId)
      throw Object.assign(new Error('The source captain is assigned to a different team. Fix the team membership before merging.'),
        { status: 409 });

    let movedMemberCount = memberRows.recordset.filter(row =>
      Number(row.teamId) === sourceTeamId).length;
    if (!captainMembership) {
      await new sql.Request(transaction)
        .input('TeamID', sql.Int, sourceTeamId)
        .input('MemberID', sql.Decimal(18, 0), source.captainMemberId)
        .query(`INSERT INTO dbo.tbl_LeagueTeamMembers (TeamID, MemberID)
          VALUES (@TeamID, @MemberID)`);
      movedMemberCount += 1;
    }

    const moved = await new sql.Request(transaction)
      .input('SourceTeamID', sql.Int, sourceTeamId)
      .input('DestinationTeamID', sql.Int, destinationTeamId)
      .query(`UPDATE dbo.tbl_LeagueTeamMembers
        SET TeamID = @DestinationTeamID
        WHERE TeamID = @SourceTeamID`);
    movedMemberCount = Math.max(movedMemberCount, moved.rowsAffected[0] || 0);

    await new sql.Request(transaction)
      .input('MemberID', sql.Decimal(18, 0), source.captainMemberId)
      .query(`UPDATE dbo.tbl_LeagueRoster
        SET IsDeleted = 1, UpdatedAt = SYSUTCDATETIME()
        WHERE MemberID = @MemberID AND Role = 'Captain' AND IsDeleted = 0`);

    const retired = await new sql.Request(transaction)
      .input('TeamID', sql.Int, sourceTeamId)
      .query(`UPDATE dbo.tbl_LeagueTeams SET IsDeleted = 1,
          UpdatedAt = SYSUTCDATETIME()
        WHERE TeamID = @TeamID AND IsDeleted = 0`);
    if (!retired.rowsAffected[0])
      throw Object.assign(new Error('The source team was changed by another request. Retry the merge.'),
        { status: 409 });

    await transaction.commit();
    res.json({ success: true, data: {
      destinationTeamId, retiredTeamId: sourceTeamId, movedMemberCount,
      destinationTeamName: destination.name, retiredTeamName: source.name,
    } });
  } catch (error) {
    if (!transaction._aborted) await transaction.rollback().catch(() => {});
    if (error.number === 2601 || error.number === 2627)
      return res.status(409).json({ success: false, message: 'A member is already assigned to another team.' });
    if (error.status)
      return res.status(error.status).json({ success: false, message: error.message });
    throw error;
  }
}));

async function saveTeam(req, res, pool, id = null) {
  const name = String(req.body.name || '').trim();
  const captainMemberId = Number(req.body.captainMemberId);
  const submitted = Array.isArray(req.body.memberIds) ? req.body.memberIds.map(Number) : [];
  const memberIds = [...new Set([captainMemberId, ...submitted])];
  if (!name || name.length > 120 || !Number.isSafeInteger(captainMemberId) ||
      captainMemberId <= 0 || memberIds.length > 100 ||
      memberIds.some(value => !Number.isSafeInteger(value) || value <= 0))
    return badRequest(res, 'Enter a team name, a captain, and up to 100 valid members.');
  const captain = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), captainMemberId)
    .query(`SELECT TOP 1 RosterID FROM dbo.tbl_LeagueRoster
      WHERE MemberID = @MemberID AND Role = 'Captain' AND IsDeleted = 0`);
  if (!captain.recordset.length)
    return badRequest(res, 'Choose a linked member from the league captain list.');
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    for (const memberId of memberIds) {
      const valid = await new sql.Request(transaction)
        .input('MemberID', sql.Decimal(18, 0), memberId)
        .input('TeamID', sql.Int, id || 0)
        .query(`SELECT TOP 1 m.MemberID,
          (SELECT TeamID FROM dbo.tbl_LeagueTeamMembers WITH (UPDLOCK, HOLDLOCK)
            WHERE MemberID = @MemberID) AS existingTeamId
          FROM dbo.tbl_MemberMaster m WHERE m.MemberID = @MemberID
            AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(m.IsActive, ''),
              CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES','1','TRUE')`);
      if (!valid.recordset.length) throw Object.assign(new Error('A selected member is inactive or missing.'), { status: 400 });
      if (valid.recordset[0].existingTeamId != null && Number(valid.recordset[0].existingTeamId) !== id)
        throw Object.assign(new Error('A selected member already belongs to another team.'), { status: 409 });
    }
    const request = new sql.Request(transaction)
      .input('Name', sql.NVarChar(120), name)
      .input('CaptainID', sql.Decimal(18, 0), captainMemberId);
    let teamId = id;
    if (id) {
      const updated = await request.input('TeamID', sql.Int, id).query(`
        UPDATE dbo.tbl_LeagueTeams SET TeamName = @Name,
          CaptainMemberID = @CaptainID, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.TeamID AS id WHERE TeamID = @TeamID AND IsDeleted = 0`);
      if (!updated.recordset.length) throw Object.assign(new Error('Team not found.'), { status: 404 });
    } else {
      const created = await request.query(`INSERT INTO dbo.tbl_LeagueTeams
        (TeamName, CaptainMemberID) OUTPUT INSERTED.TeamID AS id
        VALUES (@Name, @CaptainID)`);
      teamId = created.recordset[0].id;
    }
    await new sql.Request(transaction).input('TeamID', sql.Int, teamId)
      .query('DELETE FROM dbo.tbl_LeagueTeamMembers WHERE TeamID = @TeamID');
    for (const memberId of memberIds) {
      await new sql.Request(transaction)
        .input('TeamID', sql.Int, teamId)
        .input('MemberID', sql.Decimal(18, 0), memberId)
        .query(`INSERT INTO dbo.tbl_LeagueTeamMembers (TeamID, MemberID)
          VALUES (@TeamID, @MemberID)`);
    }
    await transaction.commit();
    res.status(id ? 200 : 201).json({ success: true, data: { id: teamId } });
  } catch (error) {
    if (!transaction._aborted) await transaction.rollback().catch(() => {});
    if (error.number === 2601 || error.number === 2627)
      return res.status(409).json({ success: false, message: 'Team name or member already exists in another team.' });
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    throw error;
  }
}

router.post('/admin/teams', route((req, res, pool) => saveTeam(req, res, pool)));
router.put('/admin/teams/:id', route((req, res, pool) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return badRequest(res, 'Invalid team ID.');
  return saveTeam(req, res, pool, id);
}));
router.delete('/admin/teams/:id', route(async (req, res, pool) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return badRequest(res, 'Invalid team ID.');
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await new sql.Request(transaction).input('TeamID', sql.Int, id)
      .query(`UPDATE dbo.tbl_LeagueTeams SET IsDeleted = 1,
        UpdatedAt = SYSUTCDATETIME() WHERE TeamID = @TeamID AND IsDeleted = 0`);
    if (!result.rowsAffected[0]) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: 'Team not found.' });
    }
    await new sql.Request(transaction).input('TeamID', sql.Int, id)
      .query('DELETE FROM dbo.tbl_LeagueTeamMembers WHERE TeamID = @TeamID');
    await transaction.commit();
    res.json({ success: true });
  } catch (error) {
    if (!transaction._aborted) await transaction.rollback().catch(() => {});
    throw error;
  }
}));

router.get('/admin/chapters', route(async (_req, res, pool) => {
  const result = await pool.request().query(`
    SELECT DISTINCT LTRIM(RTRIM(Chapter)) AS chapter
    FROM dbo.tbl_MemberMaster
    WHERE Chapter IS NOT NULL AND LTRIM(RTRIM(Chapter)) <> ''
      AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(IsActive, ''),
        CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES', '1', 'TRUE')
    ORDER BY chapter;
  `);
  res.json({ success: true, data: result.recordset });
}));

router.get('/admin/members', route(async (req, res, pool) => {
  const chapter = String(req.query.chapter || '').trim();
  if (!chapter || chapter.length > 150) return badRequest(res, 'Choose a chapter.');
  const result = await pool.request()
    .input('Chapter', sql.NVarChar(150), chapter)
    .query(`SELECT MemberID AS memberId, MemberName AS name,
      Chapter AS chapter, ISNULL(BusinessName, '') AS businessName
      FROM dbo.tbl_MemberMaster
      WHERE UPPER(LTRIM(RTRIM(Chapter))) = UPPER(@Chapter)
        AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(IsActive, ''),
          CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES', '1', 'TRUE')
      ORDER BY MemberName;`);
  res.json({ success: true, data: result.recordset });
}));

router.get('/admin/team-candidates', route(async (_req, res, pool) => {
  const result = await pool.request().query(`
    SELECT m.MemberID AS memberId, LTRIM(RTRIM(m.MemberName)) AS name,
      ISNULL(LTRIM(RTRIM(m.Chapter)), '') AS chapter,
      ISNULL(LTRIM(RTRIM(m.BusinessName)), '') AS businessName,
      tm.TeamID AS teamId, t.TeamName AS teamName
    FROM dbo.tbl_MemberMaster m
    LEFT JOIN dbo.tbl_LeagueTeamMembers tm ON tm.MemberID = m.MemberID
    LEFT JOIN dbo.tbl_LeagueTeams t ON t.TeamID = tm.TeamID AND t.IsDeleted = 0
    WHERE UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(m.IsActive, ''),
      CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES', '1', 'TRUE')
    ORDER BY m.MemberName, m.MemberID;
  `);
  res.json({ success: true, data: result.recordset });
}));

async function saveRoster(req, res, pool, id = null) {
  const memberId = Number(req.body.memberId);
  const role = req.body.role;
  if (!Number.isSafeInteger(memberId) || memberId <= 0 ||
      !ROLES.includes(role))
    return badRequest(res, 'Select a member and role.');
  let multiplier;
  try {
    multiplier = validateRosterMultiplier(role, req.body.baseMultiplier,
      req.body.boostMultiplier, req.body.boostDate);
  } catch (error) { return badRequest(res, error.message); }
  const memberResult = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .query(`SELECT TOP 1 MemberID, MemberName, Chapter
      FROM dbo.tbl_MemberMaster WHERE MemberID = @MemberID
      AND UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(IsActive, ''),
        CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) IN ('YES', '1', 'TRUE')`);
  const member = memberResult.recordset[0];
  if (!member) return badRequest(res, 'Member is inactive or was not found.');
  const duplicate = await pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .input('Role', sql.VarChar(30), role)
    .input('RosterID', sql.Int, id || 0)
    .query(`SELECT TOP 1 RosterID FROM dbo.tbl_LeagueRoster
      WHERE MemberID = @MemberID AND Role = @Role AND IsDeleted = 0
        AND RosterID <> @RosterID`);
  if (duplicate.recordset.length)
    return res.status(409).json({ success: false, message: 'This member already has that league role.' });
  const request = pool.request()
    .input('MemberID', sql.Decimal(18, 0), memberId)
    .input('DisplayName', sql.NVarChar(200), member.MemberName)
    .input('Chapter', sql.NVarChar(150), member.Chapter)
    .input('Role', sql.VarChar(30), role)
    .input('BaseMultiplier', sql.Decimal(5, 2), multiplier.baseMultiplier)
    .input('BoostMultiplier', sql.Decimal(5, 2), multiplier.boostMultiplier)
    .input('BoostDate', sql.Date, multiplier.boostDate
      ? new Date(`${multiplier.boostDate}T00:00:00Z`) : null);
  let result;
  if (id) {
    result = await request.input('RosterID', sql.Int, id).query(`
      UPDATE dbo.tbl_LeagueRoster SET MemberID = @MemberID,
        DisplayName = @DisplayName, Chapter = @Chapter, Role = @Role,
        BaseMultiplier = @BaseMultiplier,
        BoostMultiplier = @BoostMultiplier, BoostDate = @BoostDate,
        UpdatedAt = SYSUTCDATETIME()
      OUTPUT INSERTED.RosterID AS id
      WHERE RosterID = @RosterID AND IsDeleted = 0`);
    if (!result.recordset.length)
      return res.status(404).json({ success: false, message: 'Roster entry not found.' });
  } else {
    result = await request.query(`
      INSERT INTO dbo.tbl_LeagueRoster
        (MemberID, DisplayName, Chapter, Role,
          BaseMultiplier, BoostMultiplier, BoostDate)
      OUTPUT INSERTED.RosterID AS id
      VALUES (@MemberID, @DisplayName, @Chapter, @Role,
        @BaseMultiplier, @BoostMultiplier, @BoostDate)`);
  }
  res.status(id ? 200 : 201).json({ success: true, data: { id: result.recordset[0].id } });
}

router.post('/admin/roster', route((req, res, pool) => saveRoster(req, res, pool)));
router.put('/admin/roster/:id', route((req, res, pool) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return badRequest(res, 'Invalid roster ID.');
  return saveRoster(req, res, pool, id);
}));
router.delete('/admin/roster/:id', route(async (req, res, pool) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return badRequest(res, 'Invalid roster ID.');
  const result = await pool.request().input('RosterID', sql.Int, id).query(`
    UPDATE dbo.tbl_LeagueRoster SET IsDeleted = 1, UpdatedAt = SYSUTCDATETIME()
    WHERE RosterID = @RosterID AND IsDeleted = 0`);
  if (!result.rowsAffected[0])
    return res.status(404).json({ success: false, message: 'Roster entry not found.' });
  res.json({ success: true });
}));

router.post('/admin/preview', route(async (req, res, pool) => {
  const memberId = Number(req.body.memberId);
  const type = String(req.body.type || 'business');
  if (!Number.isSafeInteger(memberId) || memberId <= 0 ||
      !['o2o', 'business', 'referral'].includes(type))
    return badRequest(res, 'Select a member and activity.');
  const event = { type, amount: req.body.amount, date: req.body.date,
    boostDate: req.body.boostDate || req.body.date,
    recipientMemberId: req.body.recipientMemberId || memberId };
  if (typeof event.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(event.date))
    return badRequest(res, 'Choose a valid activity date.');
  res.json({ success: true, data: await getLeagueAward(pool, memberId, event) });
}));

module.exports = router;
