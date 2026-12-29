# December league management

1. Set `LEAGUE_ADMIN_KEY` in the API server environment to a unique secret of at least 16 characters, then restart the server.
2. Open `/admin/league/` on the API host. The ad page at `/admin/ads` links to it.
3. Enter the key to edit the point rules and captain/sponsor roster. The key is kept in the browser tab session and can be removed with **Lock studio**.

The first league request creates `dbo.tbl_LeagueConfiguration` and `dbo.tbl_LeagueRoster` in the configured SQL Server database and seeds the supplied names. This requires database table creation permission on first use. A seeded name is linked to `tbl_MemberMaster.MemberID` only when one active member matches the name and, where supplied, the chapter. Unlinked names remain visible in the admin page and have no multiplier until linked by selecting a chapter and member. Deleted seeded rows remain soft deleted and do not reappear on restart.

The API provides `GET /api/league/public` for the app and protected `/api/league/admin/*` endpoints for editing. The default league runs from 2026-12-01 through 2026-12-31, inclusive, using India dates; both dates are required in the panel. New approvals score only while the league is open and when the original entry was created within the window. O2O is fixed at **50 final points**. Business and converted referrals use editable amount bands; ₹500,000 is in the 2,000-point band and ₹500,001 starts the 5,000-point band. Business points earned by the giver use the recipient captain or sponsor's saved multiplier. Each roster entry has a regular multiplier and optional dated one-day boost. Existing approved scores are not rewritten when rules change.

The Captains & sponsors tab also has a Captain day form. It lists current and former captains from the team and roster records, including captains demoted by a merge. Choose the date and members, then save to apply a 2× multiplier to business and reference entries made on that India calendar day. The saved captain day selection uses 2× even if the recipient also has a sponsor role. Team membership and saved scores stay unchanged. The API creates `dbo.tbl_LeagueCaptainDayMembers` on first use and needs table creation permission.

Run the focused checks with `node --test src/features/league/league.test.js`.
