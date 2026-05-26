const { google } = require('googleapis');
const axios = require('axios');

const PREVIEW_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

function getAuthClient() {
  const keyFile = process.env.GDRIVE_SERVICE_ACCOUNT_KEY_FILE;

  if (keyFile) {
    return new google.auth.GoogleAuth({
      keyFile,
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    });
  }

  const email = process.env.GDRIVE_SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.GDRIVE_PRIVATE_KEY;

  if (!email || !rawKey) {
    throw new Error(
      'Google Drive credentials not configured. Set GDRIVE_SERVICE_ACCOUNT_EMAIL and GDRIVE_PRIVATE_KEY (or GDRIVE_SERVICE_ACCOUNT_KEY_FILE) in your .env file.'
    );
  }

  const privateKey = rawKey.replace(/\\n/g, '\n');

  return new google.auth.GoogleAuth({
    credentials: {
      client_email: email,
      private_key: privateKey,
    },
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
}

async function listFiles() {
  const folderId = process.env.GDRIVE_FOLDER_ID;
  if (!folderId) {
    throw new Error('GDRIVE_FOLDER_ID is not set in environment variables.');
  }

  const auth = getAuthClient();
  const drive = google.drive({ version: 'v3', auth });

  const response = await drive.files.list({
    q: `'${folderId}' in parents and trashed = false`,
    fields:
      'files(id, name, mimeType, size, modifiedTime, md5Checksum, thumbnailLink, iconLink, hasThumbnail)',
    pageSize: 1000,
    orderBy: 'name',
  });

  return (response.data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    size: f.size ? parseInt(f.size) : 0,
    modifiedTime: f.modifiedTime,
    md5Checksum: f.md5Checksum || null,
    isFolder: f.mimeType === 'application/vnd.google-apps.folder',
    thumbnailLink: f.thumbnailLink || null,
    iconLink: f.iconLink || null,
    hasThumbnail: !!f.hasThumbnail,
  }));
}

async function getFileStream(fileId) {
  const auth = getAuthClient();
  const drive = google.drive({ version: 'v3', auth });

  const response = await drive.files.get(
    { fileId, alt: 'media' },
    { responseType: 'stream' }
  );

  return response.data;
}

async function getFileMetadata(fileId) {
  const auth = getAuthClient();
  const drive = google.drive({ version: 'v3', auth });

  const response = await drive.files.get({
    fileId,
    fields: 'id, name, mimeType, size, modifiedTime',
  });

  return response.data;
}

/**
 * Thumbnail for UI: prefer Drive thumbnailLink (fetched with OAuth),
 * else small native images via alt=media.
 * @returns {Promise<{ type: 'buffer', buffer: Buffer, contentType: string } | { type: 'stream', stream: import('stream').Readable, contentType: string, size: number } | null>}
 */
async function getThumbnail(fileId) {
  const auth = getAuthClient();
  const drive = google.drive({ version: 'v3', auth });

  const { data } = await drive.files.get({
    fileId,
    fields: 'mimeType, size, thumbnailLink, hasThumbnail, name',
  });

  const client = await auth.getClient();
  const { token } = await client.getAccessToken();
  if (!token) {
    throw new Error('Could not obtain access token for Drive thumbnail.');
  }

  if (data.thumbnailLink) {
    try {
      const r = await axios.get(data.thumbnailLink, {
        responseType: 'arraybuffer',
        headers: { Authorization: `Bearer ${token}` },
        maxContentLength: 5 * 1024 * 1024,
        validateStatus: () => true,
      });
      if (r.status >= 200 && r.status < 300 && r.data) {
        const ct = r.headers['content-type'] || 'image/jpeg';
        return { type: 'buffer', buffer: Buffer.from(r.data), contentType: ct };
      }
    } catch {
      /* fall through */
    }
  }

  const mime = data.mimeType || '';
  const sz = data.size ? parseInt(data.size, 10) : 0;
  if (mime.startsWith('image/') && sz > 0 && sz <= PREVIEW_IMAGE_MAX_BYTES) {
    const media = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'stream' });
    return {
      type: 'stream',
      stream: media.data,
      contentType: mime,
      size: sz,
    };
  }

  return null;
}

module.exports = { listFiles, getFileStream, getFileMetadata, getThumbnail };
