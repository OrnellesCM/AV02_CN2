const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api', require('./routes/api'));

// Fallback to index.html for SPA
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`\n🚀 GDrive → Azure Sync running on http://localhost:${PORT}`);
  console.log(`   Google Drive Folder : ${process.env.GDRIVE_FOLDER_ID || '⚠️  GDRIVE_FOLDER_ID not set'}`);
  console.log(`   Azure Container     : ${process.env.AZURE_CONTAINER_NAME || '⚠️  AZURE_CONTAINER_NAME not set'}`);
  console.log(`   Azure Account       : ${process.env.AZURE_STORAGE_ACCOUNT_NAME || '⚠️  AZURE_STORAGE_ACCOUNT_NAME not set'}\n`);
});
