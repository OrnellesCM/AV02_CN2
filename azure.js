const { BlobServiceClient, StorageSharedKeyCredential } = require('@azure/storage-blob');

function getBlobServiceClient() {
  const sasUrl = process.env.AZURE_SAS_URL;
  const accountName = process.env.AZURE_STORAGE_ACCOUNT_NAME;
  const sasToken = process.env.AZURE_SAS_TOKEN;

  if (sasUrl) {
    return new BlobServiceClient(sasUrl);
  }

  if (!accountName || !sasToken) {
    throw new Error(
      'Azure credentials not configured. Set AZURE_STORAGE_ACCOUNT_NAME and AZURE_SAS_TOKEN (or AZURE_SAS_URL) in your .env file.'
    );
  }

  const token = sasToken.startsWith('?') ? sasToken : `?${sasToken}`;
  const url = `https://${accountName}.blob.core.windows.net${token}`;
  return new BlobServiceClient(url);
}

function getContainerClient() {
  const containerName = process.env.AZURE_CONTAINER_NAME;
  if (!containerName) {
    throw new Error('AZURE_CONTAINER_NAME is not set in environment variables.');
  }
  const blobServiceClient = getBlobServiceClient();
  return blobServiceClient.getContainerClient(containerName);
}

async function listBlobs() {
  const containerClient = getContainerClient();
  const blobs = [];

  for await (const blob of containerClient.listBlobsFlat({
    includeMetadata: true,
  })) {
    blobs.push({
      name: blob.name,
      size: blob.properties.contentLength || 0,
      lastModified: blob.properties.lastModified,
      contentType: blob.properties.contentType || 'application/octet-stream',
      etag: blob.properties.etag,
    });
  }

  return blobs.sort((a, b) => a.name.localeCompare(b.name));
}

async function uploadFromStream(blobName, stream, contentLength, contentType) {
  const containerClient = getContainerClient();
  const blockBlobClient = containerClient.getBlockBlobClient(blobName);

  await blockBlobClient.uploadStream(stream, undefined, undefined, {
    blobHTTPHeaders: { blobContentType: contentType || 'application/octet-stream' },
  });

  return blockBlobClient.url;
}

async function deleteBlob(blobName) {
  const containerClient = getContainerClient();
  const blobClient = containerClient.getBlobClient(blobName);
  await blobClient.deleteIfExists();
}

async function clearAllBlobs() {
  const containerClient = getContainerClient();
  const deleted = [];

  for await (const blob of containerClient.listBlobsFlat()) {
    await containerClient.deleteBlob(blob.name);
    deleted.push(blob.name);
  }

  return deleted;
}

async function getBlobDownloadStream(blobName) {
  const containerClient = getContainerClient();
  const blobClient = containerClient.getBlobClient(blobName);
  const downloadResponse = await blobClient.download(0);
  return {
    stream: downloadResponse.readableStreamBody,
    contentType: downloadResponse.contentType || 'application/octet-stream',
    size: downloadResponse.contentLength,
  };
}

async function blobExists(blobName) {
  const containerClient = getContainerClient();
  const blobClient = containerClient.getBlobClient(blobName);
  return blobClient.exists();
}

module.exports = {
  listBlobs,
  uploadFromStream,
  deleteBlob,
  clearAllBlobs,
  getBlobDownloadStream,
  blobExists,
};
