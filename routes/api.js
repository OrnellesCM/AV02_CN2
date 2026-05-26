const express = require('express');
const router = express.Router();
const gdrive = require('../gdrive');
const azure = require('../azure');
const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;

function isPreviewableContentType(contentType = '') {
  return contentType.startsWith('image/') || contentType.startsWith('video/');
}

// ── List files ──────────────────────────────────────────────
router.get('/gdrive/files', async (req, res) => {
  try {
    const files = await gdrive.listFiles();
    res.json({ success: true, files });
  } catch (err) {
    console.error('[GDrive] listFiles error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/azure/blobs', async (req, res) => {
  try {
    const blobs = await azure.listBlobs();
    res.json({ success: true, blobs });
  } catch (err) {
    console.error('[Azure] listBlobs error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Sync GDrive → Azure (SSE — EventSource só suporta GET) ───
router.get('/sync', async (req, res) => {
  // Use SSE to stream progress back to the client
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (data) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  try {
    send({ type: 'start', message: 'Listando arquivos do Google Drive...' });
    const driveFiles = await gdrive.listFiles();
    const eligible = driveFiles.filter((f) => !f.isFolder);

    send({ type: 'info', message: `${eligible.length} arquivo(s) encontrado(s) no Google Drive.` });
    send({ type: 'start', message: 'Listando blobs existentes no Azure...' });

    const existingBlobs = await azure.listBlobs();
    const existingNames = new Set(existingBlobs.map((b) => b.name));

    const toUpload = eligible.filter((f) => !existingNames.has(f.name));
    const skipped = eligible.length - toUpload.length;

    send({
      type: 'info',
      message: `${skipped} arquivo(s) já existem no Azure e serão ignorados. ${toUpload.length} arquivo(s) para copiar.`,
    });

    if (toUpload.length === 0) {
      send({ type: 'done', message: 'Sincronização concluída. Nenhum arquivo novo para copiar.' });
      res.end();
      return;
    }

    let copied = 0;
    let errors = 0;

    for (const file of toUpload) {
      try {
        send({ type: 'progress', message: `Copiando: ${file.name}`, file: file.name });
        const stream = await gdrive.getFileStream(file.id);
        await azure.uploadFromStream(file.name, stream, file.size, file.mimeType);
        copied++;
        send({
          type: 'file_done',
          message: `✓ ${file.name}`,
          file: file.name,
          copied,
          total: toUpload.length,
        });
      } catch (fileErr) {
        errors++;
        send({
          type: 'file_error',
          message: `✗ Erro ao copiar ${file.name}: ${fileErr.message}`,
          file: file.name,
        });
      }
    }

    send({
      type: 'done',
      message: `Sincronização concluída. ${copied} copiado(s), ${skipped} ignorado(s), ${errors} erro(s).`,
      stats: { copied, skipped, errors },
    });
  } catch (err) {
    send({ type: 'error', message: `Erro fatal: ${err.message}` });
  }

  res.end();
});

// ── Preview / Thumbnails ──────────────────────────────────────
router.get('/gdrive/thumbnail/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;
    const result = await gdrive.getThumbnail(fileId);

    if (!result) {
      res.status(404).json({ success: false, error: 'Thumbnail not available for this file.' });
      return;
    }

    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=120');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');

    if (result.type === 'buffer') {
      res.end(result.buffer);
      return;
    }

    if (result.size) res.setHeader('Content-Length', result.size);
    result.stream.pipe(res);
  } catch (err) {
    console.error('[GDrive] thumbnail error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/azure/preview/:blobName', async (req, res) => {
  try {
    const blobName = decodeURIComponent(req.params.blobName);
    const { stream, contentType, size } = await azure.getBlobDownloadStream(blobName);

    if (!isPreviewableContentType(contentType || '')) {
      res.status(415).json({ success: false, error: 'Blob type is not previewable.' });
      return;
    }

    if (size && size > PREVIEW_MAX_BYTES) {
      res.status(413).json({ success: false, error: 'Blob is too large for preview.' });
      return;
    }

    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=120');
    if (size) res.setHeader('Content-Length', size);
    stream.pipe(res);
  } catch (err) {
    console.error('[Azure] preview error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Download ─────────────────────────────────────────────────
router.get('/download/gdrive/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;
    const meta = await gdrive.getFileMetadata(fileId);
    const stream = await gdrive.getFileStream(fileId);

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(meta.name)}"`);
    res.setHeader('Content-Type', meta.mimeType || 'application/octet-stream');

    stream.pipe(res);
  } catch (err) {
    console.error('[GDrive] download error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/download/azure/:blobName', async (req, res) => {
  try {
    const blobName = decodeURIComponent(req.params.blobName);
    const { stream, contentType, size } = await azure.getBlobDownloadStream(blobName);

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(blobName)}"`);
    res.setHeader('Content-Type', contentType);
    if (size) res.setHeader('Content-Length', size);

    stream.pipe(res);
  } catch (err) {
    console.error('[Azure] download error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Delete ───────────────────────────────────────────────────
router.delete('/azure/blob/:blobName', async (req, res) => {
  try {
    const blobName = decodeURIComponent(req.params.blobName);
    await azure.deleteBlob(blobName);
    res.json({ success: true, message: `"${blobName}" excluído com sucesso.` });
  } catch (err) {
    console.error('[Azure] deleteBlob error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/azure/clear', async (req, res) => {
  try {
    const deleted = await azure.clearAllBlobs();
    res.json({ success: true, message: `${deleted.length} arquivo(s) excluído(s).`, deleted });
  } catch (err) {
    console.error('[Azure] clearAllBlobs error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

function resolveAzureAccountName() {
  const fromEnv = process.env.AZURE_STORAGE_ACCOUNT_NAME?.trim();
  if (fromEnv) return fromEnv;

  const sasUrl = process.env.AZURE_SAS_URL?.trim();
  if (sasUrl) {
    try {
      const host = new URL(sasUrl).hostname;
      const account = host.split('.')[0];
      if (account) return account;
    } catch {
      /* ignore */
    }
  }

  return '(not set)';
}

// ── Config (non-sensitive) ────────────────────────────────────
router.get('/config', (req, res) => {
  res.json({
    gdriveFolder: process.env.GDRIVE_FOLDER_ID?.trim() || '(not set)',
    azureContainer: process.env.AZURE_CONTAINER_NAME?.trim() || '(not set)',
    azureAccount: resolveAzureAccountName(),
    appTitle: process.env.APP_TITLE?.trim() || 'GDrive → Azure Sync',
  });
});

module.exports = router;
