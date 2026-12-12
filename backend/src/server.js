require('dotenv').config();
const http = require('http');
const app = require('./app');
const connectDB = require('./config/db');
const { initSocketServer } = require('./sockets/socketServer');

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();
    const server = http.createServer(app);
    initSocketServer(server);
    server.listen(PORT, () => {
      console.log(`[GuardianGrid Backend] Listening on port ${PORT} (${process.env.NODE_ENV || 'development'} mode)`);
    });
  } catch (error) {
    console.error('[GuardianGrid Backend] Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
