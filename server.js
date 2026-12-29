const express = require('express');
const http = require('http'); // 🚀 Added for Socket.IO
const { Server } = require('socket.io'); // 🚀 Added for Socket.IO
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
require('dotenv').config();

const app = express();

// 🚀 1. Create HTTP server and wrap Express app
const server = http.createServer(app);

// 🚀 2. Initialize Socket.IO
const io = new Server(server, {
  cors: {
    origin: "*", // Allows mobile app to connect
    methods: ["GET", "POST"]
  }
});

// 🚀 3. Load Socket Handler and pass 'io' instance
require('./src/utils/socketHandler')(io);

// Security and Logging Middleware
app.use(helmet());
app.use(cors());

// 🚀 THE FIX: Increased incoming payload limits to 200MB for video uploads
app.use(express.json({ limit: '200mb' })); 
app.use(express.urlencoded({ limit: '200mb', extended: true }));

app.use(morgan('dev'));  // Logs requests to the console
// Scratch images are served only by the authenticated scratch card routes.
app.use('/Uploads', (req, res, next) => {
  let requested;
  try {
    requested = decodeURIComponent(req.path).replace(/\\/g, '/');
  } catch {
    return res.sendStatus(400);
  }
  const relative = path.posix.normalize('/' + requested);
  if (relative.split('/')[1]?.replace(/[. ]+$/, '').toLowerCase() === 'offerimages') {
    return res.sendStatus(404);
  }
  next();
});
app.use('/Uploads', express.static(path.join(__dirname, 'Uploads')));
// Ads uploaded by older releases may be under the process working directory.
// Continue serving them while new uploads use the project-root directory.
if (path.resolve(process.cwd()) !== path.resolve(__dirname)) {
  app.use('/Uploads', express.static(path.join(process.cwd(), 'Uploads')));
}
app.get('/admin/ads', (_req, res) => res.sendFile(path.join(__dirname, 'admin_panel.html')));
app.get('/admin/ads.js', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'admin_panel.js'));
});
app.use('/admin/league', express.static(path.join(__dirname, 'src/features/league/admin')));
app.use('/admin/scratch-cards', express.static(path.join(__dirname, 'src/features/scratch_cards/admin')));

// Import Routes
const mobileRoutes = require('./src/routes/mobileRoutes');
const leagueRoutes = require('./src/features/league/leagueRoutes');
const scratchRoutes = require('./src/features/scratch_cards/scratchRoutes');
// const adminRoutes = require('./src/routes/adminRoutes'); 

app.get("/api/version", (req, res) => {
  res.json({
    success: true,
    version: "api-live-2026-06-02-v2",
    time: new Date().toISOString(),
  });
});

// Mount Routes
// This means all mobile APIs will start with: http://localhost:3000/api/mobile/...
app.use('/api/mobile', mobileRoutes); 
app.use('/api/league', leagueRoutes);
app.use('/api/scratch-cards', scratchRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).send({ success: false, message: 'Something broke on the server!' });
});

const PORT = process.env.PORT || 3000;

// 🚀 4. IMPORTANT: Use server.listen instead of app.listen!
const localDemo = process.env.NODE_ENV === 'development' && Boolean(process.env.LEAGUE_DEMO_START);
server.listen(PORT, localDemo ? '127.0.0.1' : undefined, () => {
    console.log(`🚀 Biztreez Server running on port ${PORT} with Sockets Enabled`);
    if (localDemo && process.env.LEAGUE_DEMO_SHARED_DB === '1') return;
    require('./src/features/meetings/meetingReminder').startMeetingReminders();
    require('./src/features/scratch_cards/scratchReminder').startScratchReminders();
});

// 🚀 THE FIX: Increased server timeout to 5 minutes so large video uploads do not drop mid-way
server.timeout = 300000;
