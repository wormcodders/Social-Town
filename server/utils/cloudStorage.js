/**
 * Cloud Storage Integration for ImgLink.cc and Catbox.moe
 * Uses native Node 18+ fetch and FormData (no external packages required)
 */
const { dbGet } = require('../db');

/**
 * Helper to fetch storage settings from the database
 */
async function getStorageSettings() {
  try {
    const row = await dbGet('SELECT imglink_api_key, catbox_userhash, storage_provider FROM ai_settings WHERE id = 1');
    if (row) return row;
  } catch (err) {
    // If columns don't exist yet, return safe defaults
  }
  return {
    imglink_api_key: process.env.IMGLINK_API_KEY || '',
    catbox_userhash: process.env.CATBOX_USERHASH || '',
    storage_provider: process.env.STORAGE_PROVIDER || 'cloud'
  };
}

/**
 * Upload an image to ImgLink.cc
 * Supports both authenticated (/api/v1/upload) and anonymous (/api/upload)
 * 
 * @param {Buffer} buffer - Image file buffer
 * @param {string} filename - Filename (e.g. photo.jpg)
 * @param {string} mimetype - MIME type (e.g. image/jpeg)
 * @param {string} [customApiKey] - Optional API key override
 * @param {string} [folder] - Target folder/album name on ImgLink (auto-created on first use)
 * @returns {Promise<{success: boolean, url: string, thumb_url: string, id: string, viewer_url: string}>}
 */
async function uploadImageToImgLink(buffer, filename = 'image.jpg', mimetype = 'image/jpeg', customApiKey = null, folder = null) {
  const settings = await getStorageSettings();
  const apiKey = (customApiKey !== null ? customApiKey : settings.imglink_api_key || '').trim();

  const formData = new FormData();
  formData.append('file', new Blob([buffer], { type: mimetype }), filename);
  if (folder && folder.trim()) {
    formData.append('folder', folder.trim());
    formData.append('album', folder.trim());
  }

  const headers = {
    'User-Agent': 'MediaShare/1.0'
  };

  if (apiKey) {
    headers['X-API-Key'] = apiKey;
    const response = await fetch('https://imglink.cc/api/v1/upload', {
      method: 'POST',
      headers,
      body: formData
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`ImgLink API returned ${response.status} ${response.statusText}: ${errText.slice(0, 250)}`);
    }

    const data = await response.json();
    return {
      success: true,
      id: data.id,
      url: data.url,
      thumb_url: data.thumbnail || data.url,
      viewer_url: data.viewer || data.url,
      delete_url: data.delete || null
    };
  } else {
    // Fall back to anonymous upload
    const response = await fetch('https://imglink.cc/api/upload', {
      method: 'POST',
      headers,
      body: formData
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`ImgLink anonymous upload returned ${response.status}: ${errText.slice(0, 250)}`);
    }

    const data = await response.json();
    const img = (data.images && data.images[0]) || data;
    return {
      success: true,
      id: img.id,
      url: img.url,
      thumb_url: img.thumbnail || img.url,
      viewer_url: img.viewer || img.url,
      delete_url: null
    };
  }
}

/**
 * Upload a video to Catbox.moe
 * 
 * @param {Buffer} buffer - Video file buffer
 * @param {string} filename - Filename (e.g. video.mp4)
 * @param {string} [customUserhash] - Optional userhash override
 * @returns {Promise<{success: boolean, url: string, filename: string}>}
 */
async function uploadVideoToCatbox(buffer, filename = 'video.mp4', customUserhash = null) {
  const settings = await getStorageSettings();
  const userhash = (customUserhash !== null ? customUserhash : settings.catbox_userhash || '').trim();

  const formData = new FormData();
  formData.append('reqtype', 'fileupload');
  if (userhash) {
    formData.append('userhash', userhash);
  }
  formData.append('fileToUpload', new Blob([buffer], { type: 'video/mp4' }), filename);

  const response = await fetch('https://catbox.moe/user/api.php', {
    method: 'POST',
    body: formData
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Catbox API returned ${response.status}: ${errText.slice(0, 250)}`);
  }

  const resultUrl = (await response.text()).trim();
  if (!resultUrl.startsWith('http')) {
    throw new Error(`Catbox upload failed with response: ${resultUrl.slice(0, 200)}`);
  }

  const baseFilename = resultUrl.split('/').pop();
  return {
    success: true,
    url: resultUrl,
    filename: baseFilename
  };
}

/**
 * Delete an image from ImgLink.cc
 */
async function deleteFromImgLink(imageId, customApiKey = null) {
  if (!imageId) return { success: false, error: 'No image ID provided' };
  const settings = await getStorageSettings();
  const apiKey = (customApiKey !== null ? customApiKey : settings.imglink_api_key || '').trim();

  if (!apiKey) {
    return { 
      success: false, 
      error: 'ImgLink API Key is not configured. An API Key is required by ImgLink to delete images from their CDN (anonymous uploads cannot be deleted via API).' 
    };
  }

  try {
    const response = await fetch(`https://imglink.cc/api/v1/image/${imageId}`, {
      method: 'DELETE',
      headers: {
        'X-API-Key': apiKey,
        'User-Agent': 'MediaShare/1.0'
      }
    });

    if (response.ok) {
      return { success: true };
    }
    const errText = await response.text().catch(() => '');
    return { success: false, error: `ImgLink delete returned ${response.status}: ${errText.slice(0, 200)}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Delete a video from Catbox.moe
 */
async function deleteFromCatbox(filenameOrUrl, customUserhash = null) {
  if (!filenameOrUrl) return { success: false, error: 'No file provided' };
  const settings = await getStorageSettings();
  const userhash = (customUserhash !== null ? customUserhash : settings.catbox_userhash || '').trim();

  if (!userhash) {
    return { 
      success: false, 
      error: 'Catbox userhash is not configured. A userhash is required by Catbox to delete files (anonymous uploads cannot be deleted via API).' 
    };
  }

  const filename = filenameOrUrl.split('/').pop().trim();
  const formData = new FormData();
  formData.append('reqtype', 'deletefiles');
  formData.append('userhash', userhash);
  formData.append('files', filename);

  try {
    const response = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      body: formData
    });

    const text = await response.text();
    return { success: response.ok, message: text.trim() };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Test ImgLink API Key connection
 */
async function testImgLinkConnection(apiKey) {
  const key = (apiKey || '').trim();
  if (!key) {
    // If empty, verify anonymous reachability
    try {
      const resp = await fetch('https://imglink.cc/api/upload', {
        method: 'OPTIONS',
        headers: { 'User-Agent': 'MediaShare/1.0' }
      });
      return {
        success: true,
        mode: 'anonymous',
        message: 'ImgLink is reachable (Anonymous mode: uploads work without key, limited to 10/10min per IP).'
      };
    } catch (err) {
      return { success: false, error: `Could not reach ImgLink.cc: ${err.message}` };
    }
  }

  try {
    const resp = await fetch('https://imglink.cc/api/v1/me', {
      method: 'GET',
      headers: {
        'X-API-Key': key,
        'User-Agent': 'MediaShare/1.0'
      }
    });

    if (resp.ok) {
      const data = await resp.json().catch(() => ({}));
      return {
        success: true,
        mode: 'authenticated',
        message: 'ImgLink API key verified successfully! Authenticated uploads enabled (100 uploads/hr).',
        details: data
      };
    }

    if (resp.status === 401 || resp.status === 403) {
      return {
        success: false,
        error: 'Invalid ImgLink API Key. Please check the key in your ImgLink dashboard.'
      };
    }

    const err = await resp.text().catch(() => '');
    return {
      success: false,
      error: `ImgLink returned HTTP ${resp.status}: ${err.slice(0, 200)}`
    };
  } catch (err) {
    return { success: false, error: `Failed to connect to ImgLink.cc: ${err.message}` };
  }
}

/**
 * Test Catbox.moe userhash connection
 */
async function testCatboxConnection(userhash) {
  const hash = (userhash || '').trim();
  try {
    // Catbox API responds to POST
    const formData = new FormData();
    formData.append('reqtype', 'fileupload');
    if (hash) {
      formData.append('userhash', hash);
    }
    // Ping with an empty test to check connectivity & hash
    const resp = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      body: formData
    });

    const text = await resp.text();
    // Catbox returns error messages in text
    if (text.toLowerCase().includes('userhash does not exist') || text.toLowerCase().includes('invalid userhash')) {
      return {
        success: false,
        error: 'Catbox userhash is invalid. Please verify your account userhash from catbox.moe.'
      };
    }

    return {
      success: true,
      mode: hash ? 'authenticated' : 'anonymous',
      message: hash 
        ? 'Catbox.moe is connected! Uploads will be linked to your userhash with file deletion capability.' 
        : 'Catbox.moe is reachable! (Anonymous mode enabled: videos upload freely, cannot be deleted via API).'
    };
  } catch (err) {
    return { success: false, error: `Failed to reach Catbox.moe: ${err.message}` };
  }
}

/**
 * Extract image ID from an ImgLink URL
 */
function extractImgLinkId(url) {
  if (!url) return null;
  const trimmed = url.trim();
  // If it's already a bare ID (alphanumeric, -, _)
  if (/^[a-zA-Z0-9_-]{4,32}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return null;
    const last = segments[segments.length - 1];
    const id = last.replace(/\.[a-zA-Z0-9]+$/, '');
    if (/^[a-zA-Z0-9_-]+$/.test(id)) {
      return id;
    }
  } catch (e) {
    const base = trimmed.split('/').pop().split('?')[0].split('.')[0];
    if (/^[a-zA-Z0-9_-]+$/.test(base)) return base;
  }
  return null;
}

/**
 * Unified deletion helper for a media item across all storage providers
 */
async function deleteMediaItem(item) {
  if (!item) return { success: false, cloud_deleted: false };
  const { original_url, thumb_url, storage_provider, external_id } = item;
  let cloud_deleted = true;
  let warning = null;

  // 1. If original was on ImgLink
  if (storage_provider === 'imglink' || (original_url && original_url.includes('imglink.cc'))) {
    const id = external_id || extractImgLinkId(original_url);
    if (id) {
      const res = await deleteFromImgLink(id).catch(e => ({ success: false, error: e.message }));
      if (res && !res.success) {
        cloud_deleted = false;
        warning = res.error || 'ImgLink API key required for remote deletion';
      }
    }
  }

  // 2. If original was on Catbox
  if (storage_provider === 'catbox' || (original_url && original_url.includes('catbox.moe'))) {
    const file = external_id || original_url;
    const res = await deleteFromCatbox(file).catch(e => ({ success: false, error: e.message }));
    if (res && !res.success) {
      cloud_deleted = false;
      warning = res.error || 'Catbox userhash required for remote deletion';
    }
  }

  // 3. If thumb_url was also on ImgLink (e.g. video poster)
  if (thumb_url && thumb_url.includes('imglink.cc')) {
    const thumbId = extractImgLinkId(thumb_url);
    if (thumbId && thumbId !== external_id) {
      await deleteFromImgLink(thumbId).catch(() => {});
    }
  }

  // 4. Local disk cleanup fallback
  if (original_url && original_url.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(original_url).catch(() => {});
  }
  if (thumb_url && thumb_url.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(thumb_url).catch(() => {});
  }

  return { success: true, cloud_deleted, warning };
}

/**
 * Delete an avatar from ImgLink or local disk
 */
async function deleteAvatar(avatarUrl) {
  if (!avatarUrl || avatarUrl === '/uploads/avatars/default.svg') return { success: true };
  if (avatarUrl.includes('imglink.cc')) {
    const id = extractImgLinkId(avatarUrl);
    if (id) {
      console.log(`[deleteAvatar] Deleting avatar from ImgLink with ID: ${id} (URL: ${avatarUrl})`);
      const res = await deleteFromImgLink(id).catch(e => {
        console.warn('[deleteAvatar] ImgLink delete error:', e.message);
        return { success: false, error: e.message };
      });
      return res;
    }
  } else if (avatarUrl.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(avatarUrl).catch(() => {});
    return { success: true };
  }
  return { success: true };
}

/**
 * Create a folder / album on ImgLink.cc
 * 
 * @param {string} title - Folder / Album title (e.g. subject profile name)
 * @param {string} [description] - Optional description
 * @param {string} [customApiKey] - Optional API key override
 * @returns {Promise<{success: boolean, id?: string, title?: string, error?: string}>}
 */
async function createImgLinkAlbum(title, description = '', customApiKey = null) {
  if (!title || !title.trim()) return { success: false, error: 'Album title required' };
  const settings = await getStorageSettings();
  const apiKey = (customApiKey !== null ? customApiKey : settings.imglink_api_key || '').trim();
  if (!apiKey) {
    return { success: false, error: 'ImgLink API key not configured' };
  }

  try {
    const response = await fetch('https://imglink.cc/api/albums', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'User-Agent': 'MediaShare/1.0'
      },
      body: JSON.stringify({
        title: title.trim(),
        description: description || `Subject profile folder for ${title.trim()}`,
        isPublic: true
      })
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn(`[ImgLink Album] create failed (${response.status}): ${errText.slice(0, 200)}`);
      return { success: false, error: `ImgLink returned ${response.status}` };
    }

    const data = await response.json();
    return { success: true, id: data.id || data.albumId, title: data.title || title };
  } catch (err) {
    console.warn('[ImgLink Album] Exception creating album:', err.message);
    return { success: false, error: err.message };
  }
}

module.exports = {
  getStorageSettings,
  uploadImageToImgLink,
  uploadVideoToCatbox,
  deleteFromImgLink,
  deleteFromCatbox,
  deleteMediaItem,
  deleteAvatar,
  extractImgLinkId,
  testImgLinkConnection,
  testCatboxConnection,
  createImgLinkAlbum
};
