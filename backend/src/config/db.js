const mongoose = require('mongoose');

const connectDB = async (customUri = null) => {
  try {
    const mongoURI = customUri || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/guardiangrid';
    const conn = await mongoose.connect(mongoURI);
    console.log(`[MongoDB] Connected successfully: ${conn.connection.host}/${conn.connection.name}`);
    return conn;
  } catch (error) {
    console.error(`[MongoDB] Connection error: ${error.message}`);
    if (process.env.NODE_ENV !== 'test') {
      process.exit(1);
    }
    throw error;
  }
};

module.exports = connectDB;
