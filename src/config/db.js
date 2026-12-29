const sql = require('mssql');
require('dotenv').config();

const dbConfig = {
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    server: process.env.DB_SERVER, 
    options: {
        encrypt: false, // Set to true if using Azure
        trustServerCertificate: true 
    }
};

const poolPromise = new sql.ConnectionPool(dbConfig)
    .connect()
    .then(pool => {
        console.log('✅ Connected to Biztreez MSSQL Database');
        return pool;
    })
    .catch(err => console.log('❌ Database Connection Failed!', err));

module.exports = { sql, poolPromise };