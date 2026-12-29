# League team merge API contract

## Captain day
GET /api/league/admin/captain-day accepts an optional `date` in YYYY-MM-DD and returns current and former captain candidates, their selection for that date, and the league window. The default date is tomorrow in Asia/Kolkata.

PUT /api/league/admin/captain-day accepts `date` and `memberIds`. It replaces that date's selection atomically. Today and future dates inside the league window are accepted. Selected recipients use 2× for business and reference entries made on that date, including recipients with another league role. Existing scores and team membership remain unchanged. Both routes require the existing `x-league-admin-key`.

POST /api/league/admin/teams/merge
- Authorization: existing x-league-admin-key.
- JSON: destinationTeamId and sourceTeamId, both positive integer IDs.
- Destination team/captain remains active.
- Every source member, including its captain, moves to the destination.
- Source captain's active Captain roster role is deactivated; another independent role remains.
- Source team is soft-deleted.
- Approved activity/points are unchanged; all writes commit or roll back together.

Success data: destinationTeamId, retiredTeamId and movedMemberCount.
Errors: 400 invalid/equal IDs; 401 invalid key; 503 missing server key; 404 missing/inactive team; 409 inconsistent captain/membership; 500 unexpected database error.

GET /api/league/public stays unchanged and returns only active teams with id/name/captain/members.

## Business daily approval rule
POST /api/mobile/business/approve accepts the existing businessId payload. During an active league, approval checks the stored SeedBusinessDate, not the calendar day on which approval is submitted. A previously approved Business Given row for the same FromMemberID -> ToMemberID and SeedBusinessDate blocks approval with HTTP 409. Other pending rows do not block the first approval; once one row is approved, later duplicates remain pending and cannot be approved. The reverse direction (B -> A) is an independent daily entry. Business submission continues to allow only today's date and applies the existing same-direction daily creation limit.

## Scratch card history filters and export
GET /api/scratch-cards/admin/history accepts optional `before`, `status`, `member`, `sponsor`, `from`, and `to` query parameters. Status values are `all`, `claimed`, `used`, `claimed_or_used`, `scratched`, `claimed_or_scratched`, `unscratched`, or `expired`. `claimed_or_used` includes every card with a claim timestamp (including later-expired cards) and every redeemed card. Member and sponsor are case-insensitive name or member-ID searches. Dates are inclusive calendar dates in Asia/Kolkata. Filtered summary counts and the 50-row cursor page use the same filters.

GET /api/scratch-cards/admin/history/export accepts the same filters and returns a UTF-8 CSV file that opens in Excel, containing every matching card (not only the currently displayed page). Both endpoints require the existing `x-league-admin-key` authorization.
