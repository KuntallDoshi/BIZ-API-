# Titan's League scratch cards

Admin page: `/admin/scratch-cards/`. Interactive HTML/CSS/canvas preview: `/admin/scratch-cards/demo.html`. The supplied Titan's League image is served from `/admin/league/titan-league.png` and is also shown in League Studio.

Admin create, edit, delete, chapter and sponsor routes use `x-league-admin-key` with the existing `LEAGUE_ADMIN_KEY` server environment variable. They do **not** require a member Bearer token. Keep the key private; all writes remain protected. Sponsor dropdowns include linked active Platinum, Gold and Silver members from `tbl_LeagueRoster` and `tbl_MemberMaster`. A unique database index permits only one current offer per sponsor; deleting it allows a replacement. Issued cards retain a snapshot if the admin edits or deletes the offer.

The first scratch API request creates `dbo.tbl_LeagueScratchOffers` and `dbo.tbl_LeagueScratchCards`; SQL Server table creation permission is required once. Admin routes are under `/api/scratch-cards/admin`:

- `GET /chapters`, `GET /sponsors?chapter=...`, `GET /offers`
- `POST /offers`, `PUT /offers/:id`, `DELETE /offers/:id`
- Offer body: `{ "chapter": "Anannt", "sponsorMemberId": 123, "title": "20% off your next service", "description": "Valid on your next purchase.", "isActive": true }`

Member routes use the existing mobile login Bearer token: `GET /api/scratch-cards/my`, `GET /available?sponsorMemberId=...`, `POST /:id/reveal`, and `POST /:id/claim`.

When a normal member's business to a listed sponsor is approved during the active league, one active offer is chosen randomly from **another** listed sponsor. The business recipient's own offer is excluded. If no other eligible offer exists, no card is issued. The card stores the selected offer sponsor ID, so a claimed reward can be selected on a later business entry to that selected sponsor. The giver and selected offer sponsor receive push notifications when the card is issued; both receive notifications when it is used. Cards expire after seven days, and reveal, claim, and redemption stop when the league window closes. The Flutter app shows live cards only during the API-configured league window; local sample cards remain available solely in explicit preview tests.
