const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const config = require('../config');
const { dbGet, dbRun, dbAll, initSupabase } = require('../db');

/**
 * Retrieve current AI & Cloud configuration from the database.
 */
async function getAISettings() {
  const envSupabase = config.SUPABASE_DATABASE_URL || config.DATABASE_URL || '';
  const defaultDbProvider = config.DATABASE_PROVIDER || (envSupabase ? 'supabase' : 'sqlite');
  const defaultStorageProvider = config.STORAGE_PROVIDER || 'cloud';

  try {
    const row = await dbGet('SELECT * FROM ai_settings WHERE id = 1');
    if (row) {
      return {
        id: row.id || 1,
        llm_endpoint: row.llm_endpoint || config.LLM_ENDPOINT || 'http://localhost:11434/v1',
        llm_api_key: row.llm_api_key || config.LLM_API_KEY || '',
        llm_model: row.llm_model || config.LLM_MODEL || 'llama3.2-vision',
        llm_prompt: row.llm_prompt || '',
        face_api_endpoint: row.face_api_endpoint || config.FACE_API_ENDPOINT || 'oxrynajtae/FaceComparision',
        face_api_key: row.face_api_key || config.FACE_API_KEY || '',
        face_duplicate_threshold: row.face_duplicate_threshold ?? 75.0,
        face_consistency_threshold: row.face_consistency_threshold ?? 60.0,
        auto_check_enabled: row.auto_check_enabled ?? 1,
        imglink_api_key: row.imglink_api_key || config.IMGLINK_API_KEY || '',
        catbox_userhash: row.catbox_userhash || config.CATBOX_USERHASH || '',
        storage_provider: row.storage_provider || defaultStorageProvider,
        supabase_connection_string: row.supabase_connection_string || envSupabase,
        database_provider: row.database_provider || defaultDbProvider
      };
    }
  } catch (err) {
    console.warn('[getAISettings] Notice:', err.message);
  }
  
  // Return default settings if none found
  return {
    id: 1,
    llm_endpoint: config.LLM_ENDPOINT || 'http://localhost:11434/v1',
    llm_api_key: config.LLM_API_KEY || '',
    llm_model: config.LLM_MODEL || 'llama3.2-vision',
    llm_prompt: '',
    face_api_endpoint: config.FACE_API_ENDPOINT || 'oxrynajtae/FaceComparision',
    face_api_key: config.FACE_API_KEY || '',
    face_duplicate_threshold: 75.0,
    face_consistency_threshold: 60.0,
    auto_check_enabled: 1,
    imglink_api_key: config.IMGLINK_API_KEY || '',
    catbox_userhash: config.CATBOX_USERHASH || '',
    storage_provider: defaultStorageProvider,
    supabase_connection_string: envSupabase,
    database_provider: defaultDbProvider
  };
}

/**
 * Update AI & Cloud configuration in the database.
 */
async function updateAISettings(settings) {
  const current = await getAISettings();
  const updated = {
    llm_endpoint: settings.llm_endpoint ?? current.llm_endpoint,
    llm_api_key: settings.llm_api_key !== undefined ? settings.llm_api_key : current.llm_api_key,
    llm_model: settings.llm_model ?? current.llm_model,
    llm_prompt: settings.llm_prompt ?? current.llm_prompt,
    face_api_endpoint: settings.face_api_endpoint ?? current.face_api_endpoint,
    face_api_key: settings.face_api_key !== undefined ? settings.face_api_key : current.face_api_key,
    face_duplicate_threshold: settings.face_duplicate_threshold ?? current.face_duplicate_threshold,
    face_consistency_threshold: settings.face_consistency_threshold ?? current.face_consistency_threshold,
    auto_check_enabled: settings.auto_check_enabled !== undefined ? (settings.auto_check_enabled ? 1 : 0) : current.auto_check_enabled,
    imglink_api_key: settings.imglink_api_key !== undefined ? settings.imglink_api_key : current.imglink_api_key,
    catbox_userhash: settings.catbox_userhash !== undefined ? settings.catbox_userhash : current.catbox_userhash,
    storage_provider: settings.storage_provider ?? current.storage_provider,
    supabase_connection_string: settings.supabase_connection_string !== undefined ? settings.supabase_connection_string : current.supabase_connection_string,
    database_provider: settings.database_provider ?? current.database_provider
  };

  await dbRun(
    `UPDATE ai_settings SET
      llm_endpoint = ?,
      llm_api_key = ?,
      llm_model = ?,
      llm_prompt = ?,
      face_api_endpoint = ?,
      face_api_key = ?,
      face_duplicate_threshold = ?,
      face_consistency_threshold = ?,
      auto_check_enabled = ?,
      imglink_api_key = ?,
      catbox_userhash = ?,
      storage_provider = ?,
      supabase_connection_string = ?,
      database_provider = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = 1`,
    [
      updated.llm_endpoint,
      updated.llm_api_key,
      updated.llm_model,
      updated.llm_prompt,
      updated.face_api_endpoint,
      updated.face_api_key,
      updated.face_duplicate_threshold,
      updated.face_consistency_threshold,
      updated.auto_check_enabled,
      updated.imglink_api_key,
      updated.catbox_userhash,
      updated.storage_provider,
      updated.supabase_connection_string,
      updated.database_provider
    ]
  );

  // Always mirror configuration to local SQLite bootstrap so server reboots can auto-connect
  try {
    const { db: sqliteDb } = require('../db');
    if (sqliteDb) {
      sqliteDb.run(
        `UPDATE ai_settings SET
          llm_endpoint = ?,
          llm_api_key = ?,
          llm_model = ?,
          llm_prompt = ?,
          face_api_endpoint = ?,
          face_api_key = ?,
          face_duplicate_threshold = ?,
          face_consistency_threshold = ?,
          auto_check_enabled = ?,
          imglink_api_key = ?,
          catbox_userhash = ?,
          storage_provider = ?,
          supabase_connection_string = ?,
          database_provider = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = 1`,
        [
          updated.llm_endpoint,
          updated.llm_api_key,
          updated.llm_model,
          updated.llm_prompt,
          updated.face_api_endpoint,
          updated.face_api_key,
          updated.face_duplicate_threshold,
          updated.face_consistency_threshold,
          updated.auto_check_enabled,
          updated.imglink_api_key,
          updated.catbox_userhash,
          updated.storage_provider,
          updated.supabase_connection_string,
          updated.database_provider
        ],
        () => {}
      );
    }
  } catch (_) {}

  // If switching database provider to Supabase, activate it
  if (updated.database_provider === 'supabase' && updated.supabase_connection_string) {
    try {
      await initSupabase(updated.supabase_connection_string);
    } catch (dbErr) {
      console.warn('[updateAISettings] Failed to switch to Supabase:', dbErr.message);
    }
  }

  return updated;
}

/**
 * Resolve an avatar or media URL/path to an absolute file path.
 * If already an HTTP/HTTPS URL, returns the URL.
 */
function resolveFilePath(urlOrPath) {
  if (!urlOrPath) return null;
  if (typeof urlOrPath === 'string' && (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://'))) {
    return urlOrPath;
  }
  if (path.isAbsolute(urlOrPath) && fs.existsSync(urlOrPath)) {
    return urlOrPath;
  }

  // If path starts with /uploads/
  let relPath = urlOrPath;
  if (relPath.startsWith('/')) {
    relPath = relPath.substring(1);
  }
  if (relPath.startsWith('uploads/')) {
    relPath = relPath.replace(/^uploads\//, '');
    const fullPath = path.join(config.UPLOAD_DIR, relPath);
    if (fs.existsSync(fullPath)) return fullPath;
  }

  // Fallback checks
  const directPath = path.join(config.ROOT_DIR, relPath);
  if (fs.existsSync(directPath)) return directPath;

  const inUploadDir = path.join(config.UPLOAD_DIR, path.basename(urlOrPath));
  if (fs.existsSync(inUploadDir)) return inUploadDir;

  const inAvatars = path.join(config.UPLOAD_DIR, 'avatars', path.basename(urlOrPath));
  if (fs.existsSync(inAvatars)) return inAvatars;

  return null;
}

/**
 * Convert local image file or remote image URL to base64 Data URL.
 */
async function imageInputToDataUrl(urlOrPath) {
  if (!urlOrPath) return null;

  // Handle remote HTTP/HTTPS image URL (e.g. from imglink.cc)
  if (typeof urlOrPath === 'string' && (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://'))) {
    try {
      const resp = await fetch(urlOrPath, { headers: { 'User-Agent': 'MediaShare/1.0' } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arrayBuffer = await resp.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const mime = resp.headers.get('content-type') || 'image/jpeg';
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch (e) {
      console.warn('[imageInputToDataUrl] Could not fetch remote URL, passing direct URL:', e.message);
      return urlOrPath;
    }
  }

  // Handle local file
  const filePath = resolveFilePath(urlOrPath);
  if (!filePath || !fs.existsSync(filePath)) return null;

  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml'
  };
  const mimeType = mimeTypes[ext] || 'image/jpeg';
  const buffer = fs.readFileSync(filePath);
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

/**
 * Convert local image file to base64 Data URL synchronously (legacy helper)
 */
function fileToDataUrl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml'
  };
  const mimeType = mimeTypes[ext] || 'image/jpeg';
  const buffer = fs.readFileSync(filePath);
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

/**
 * Diverse ethnic name & bio pools for intelligent profile generation.
 */
const DIVERSE_NAME_POOLS = [
  {
    country: 'India',
    firstNames: ['Kiara', 'Aisha', 'Meera', 'Rhea', 'Tara', 'Dia', 'Roshni', 'Kavya', 'Simran', 'Tanya', 'Zoya', 'Naina', 'Sanjana', 'Pooja', 'Mira', 'Aditi', 'Natasha', 'Shanaya', 'Alia', 'Ishani', 'Kritika', 'Riddhima', 'Avani', 'Suhana', 'Palak', 'Tanvi', 'Anvi', 'Vaani'],
    surnames: ['Kapoor', 'Verma', 'Mehra', 'Singhania', 'Deshmukh', 'Sen', 'Roy', 'Joshi', 'Patel', 'Nair', 'Chauhan', 'Merchant', 'Saxena', 'Bose', 'Reddy', 'Iyer', 'Menon', 'Kashyap', 'Chhabra', 'Khanna', 'Malhotra', 'Bhatia', 'Oberoi', 'Talwar', 'Chowdhury', 'Dhar'],
    bios: [
      'Blending effortless minimalism with high-fashion allure. Chasing golden sunsets, dewy aesthetics, and unapologetic self-expression ✨📸',
      'From runway glances to intimate chai cafes. Curating statement silhouettes with a touch of modern romance and regal grace 🕊️💫',
      'Living between bold modern glamour and soulful heritage. Here for haute couture, film photography, and fearless ambition 💋✨',
      'Quiet luxury meets vibrant energy. Celebrating everyday poetry through curated style and luminous elegance 🥂🌸'
    ]
  },
  {
    country: 'United States',
    firstNames: ['Harper', 'Sienna', 'Emma', 'Olivia', 'Maya', 'Clara', 'Chloe', 'Gemma', 'Stella', 'Natalie', 'Zoe', 'Seraphina', 'Luna', 'Celeste', 'Kendall', 'Brooke'],
    surnames: ['Brooks', 'Miller', 'Vance', 'Sinclair', 'Bennett', 'Collins', 'Ward', 'Sterling', 'Holt', 'Wilder', 'Hayes', 'Monroe', 'Preston', 'Carrington'],
    bios: [
      'East Coast ambition with West Coast golden light. Digital curator addicted to vintage denim, architectural lines, and dirty martinis 🍸✨',
      'Chasing horizon lines and editorial minimalism. Finding magic in simplicity, tailored blazers, and street-style spontaneity 📷🖤',
      'Living life in full color and timeless style. Aesthetic curator, sunset chaser, and luxury daydreamer 🌴💫'
    ]
  },
  {
    country: 'France',
    firstNames: ['Camille', 'Chloe', 'Elodie', 'Celine', 'Juliette', 'Ines', 'Margaux', 'Leonie', 'Amelie', 'Manon'],
    surnames: ['Laurent', 'Dupont', 'Moreau', 'Fontaine', 'Beaumont', 'Lefebvre', 'Renard', 'Girard', 'Vidal', 'Mercier'],
    bios: [
      'Effortless Parisian chic with a modern editorial edge. Believer in red lipstick, oversized trenches, and unhurried café mornings ☕💋',
      'Where classic romance meets contemporary haute couture. Crafting visual stories through light, shadow, and timeless elegance 🥐✨'
    ]
  },
  {
    country: 'Japan',
    firstNames: ['Hana', 'Aoi', 'Kaori', 'Haruka', 'Sora', 'Ren', 'Suki', 'Emi', 'Yuki', 'Ayaka'],
    surnames: ['Tanaka', 'Takahashi', 'Morita', 'Sato', 'Nakamura', 'Watanabe', 'Ito', 'Yamamoto', 'Kobayashi', 'Kato'],
    bios: [
      'Tokyo neon nights meet serene wabi-sabi minimalism. Capturing avant-garde silhouettes and delicate aesthetic details 🌸🖤',
      'Visual designer and aesthetic explorer. Blending futuristic streetwear with timeless Japanese craftsmanship 🍵✨'
    ]
  },
  {
    country: 'Brazil',
    firstNames: ['Camila', 'Valentina', 'Luciana', 'Isabella', 'Gabriela', 'Elena', 'Paloma', 'Mariana', 'Bianca', 'Larissa'],
    surnames: ['Silva', 'Costa', 'Santos', 'Rios', 'Morales', 'Ramos', 'Vega', 'Delgado', 'Castillo', 'Navarro'],
    bios: [
      'Sun-drenched tropics and unstoppable rhythm. Embracing bold textures, golden skin, and magnetic Latin elegance 🌊🌺',
      'Radiant warmth with high-fashion charisma. Living for ocean horizons, vibrant prints, and midnight celebrations 🌴✨'
    ]
  },
  {
    country: 'Italy',
    firstNames: ['Isabella', 'Chiara', 'Alessia', 'Giulia', 'Elena', 'Sofia', 'Francesca', 'Beatrice', 'Vittoria'],
    surnames: ['Rossi', 'Ferrari', 'Romano', 'Conti', 'De Luca', 'Costa', 'Marchetti', 'Moretti', 'Galli'],
    bios: [
      'La dolce vita embodied in modern silhouette. Silk scarves, Mediterranean sunshine, and unapologetic grandeur 🍋🍷',
      'Artistic soul rooted in timeless Milanese tailoring. Celebrating passion, craftsmanship, and pure Italian glamour 🏛️✨'
    ]
  }
];

/**
 * Generate a unique, non-duplicative profile fallback across diverse cultures.
 */
function generateDiverseProfile(existingNames = []) {
  const normExisting = existingNames.map(n => n.trim().toLowerCase());
  const normSurnames = existingNames.map(n => {
    const parts = n.trim().split(/\s+/);
    return parts[parts.length - 1].toLowerCase();
  });

  // Shuffle pools so we explore diverse nationalities
  const shuffledPools = [...DIVERSE_NAME_POOLS].sort(() => Math.random() - 0.5);

  for (const pool of shuffledPools) {
    const shuffledFirst = [...pool.firstNames].sort(() => Math.random() - 0.5);
    const shuffledLast = [...pool.surnames].sort(() => Math.random() - 0.5);

    for (const fn of shuffledFirst) {
      for (const ln of shuffledLast) {
        const candidate = `${fn} ${ln}`;
        if (!normExisting.includes(candidate.toLowerCase()) && !normSurnames.includes(ln.toLowerCase())) {
          const bio = pool.bios[Math.floor(Math.random() * pool.bios.length)];
          const age = Math.floor(Math.random() * 8) + 21; // 21 - 28
          return {
            name: candidate,
            country: pool.country,
            age,
            bio
          };
        }
      }
    }
  }

  // Fallback with unique counter if all combinations exhausted
  const pool = DIVERSE_NAME_POOLS[0];
  const fn = pool.firstNames[Math.floor(Math.random() * pool.firstNames.length)];
  const ln = pool.surnames[Math.floor(Math.random() * pool.surnames.length)];
  const age = Math.floor(Math.random() * 8) + 21;
  const uniqueName = `${fn} ${ln} ${Math.floor(Math.random() * 90 + 10)}`;
  return {
    name: uniqueName,
    country: pool.country,
    age,
    bio: pool.bios[0]
  };
}

/**
 * Call the configured Vision LLM to analyze the avatar image and extract profile details.
 * Ensures generated name is unique and avoids repeating existing profile names/surnames.
 */
async function analyzeAvatarWithLLM(avatarPathOrUrl) {
  // Query all existing subject names from DB to enforce uniqueness
  let existingNames = [];
  try {
    const subjects = await dbAll('SELECT name FROM subjects WHERE is_active = 1 OR is_active IS NULL');
    existingNames = (subjects || []).map(s => s.name?.trim()).filter(Boolean);
  } catch (dbErr) {
    console.warn('[analyzeAvatarWithLLM] Could not query existing subjects:', dbErr.message);
  }

  const dataUrl = await imageInputToDataUrl(avatarPathOrUrl);
  if (!dataUrl) {
    console.warn(`[analyzeAvatarWithLLM] Avatar image could not be loaded into Data URL: ${avatarPathOrUrl}. Using diverse generator.`);
    return generateDiverseProfile(existingNames);
  }

  const settings = await getAISettings();
  if (!settings.llm_endpoint || !settings.llm_endpoint.trim()) {
    console.log('[analyzeAvatarWithLLM] LLM endpoint not configured. Using intelligent diverse generator.');
    return generateDiverseProfile(existingNames);
  }

  let endpoint = settings.llm_endpoint.trim();
  if (endpoint.endsWith('/')) {
    endpoint = endpoint.slice(0, -1);
  }
  if (!endpoint.endsWith('/chat/completions')) {
    endpoint = `${endpoint}/chat/completions`;
  }

  const existingListStr = existingNames.length > 0 ? existingNames.join(', ') : 'None yet';

  const systemPrompt = settings.llm_prompt && settings.llm_prompt.trim().length > 0
    ? settings.llm_prompt
    : `You are an expert AI stylist and creative profiler. Analyze the portrait/avatar image provided and return structured data about the person.
Your response MUST be a single, valid JSON object with the following fields:
- "country": Inferred country or nationality of origin (e.g. "India", "United States", "France", "Japan", "Italy", "Brazil", etc.).
- "age": A realistic estimated integer age (e.g. 24).
- "name": A realistic, natural full name appropriate for the inferred country. CRITICAL REQUIREMENT: You MUST NOT reuse any of these existing names or surnames: [${existingListStr}]. Generate a 100% unique, fresh first name and surname.
- "bio": A short, glamorous, engaging bio (2-3 sentences, maximum 400 characters) written in an authentic tone that highlights her aesthetic, style, and charisma.
Output strictly JSON without markdown delimiters or extra text.`;

  const userPrompt = `Analyze this profile picture/avatar.
Identify her country, estimate her age, choose a DISTINCT, NON-DUPLICATE authentic name (DO NOT use any existing name: ${existingListStr}), and write an attractive, glamorous bio.
Return strictly valid JSON with keys: "country", "age", "name", "bio".`;

  const payload = {
    model: settings.llm_model || 'llama3.2-vision',
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: dataUrl } }
        ]
      }
    ],
    temperature: 0.8,
    max_tokens: 600
  };

  const headers = { 'Content-Type': 'application/json' };
  if (settings.llm_api_key && settings.llm_api_key.trim().length > 0) {
    headers['Authorization'] = `Bearer ${settings.llm_api_key.trim()}`;
  }

  try {
    // 8-second timeout so offline or broken tunnel endpoints fail fast and gracefully
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw new Error(`LLM API returned ${response.status} ${response.statusText}: ${errorBody.slice(0, 300)}`);
    }

    const result = await response.json();
    const rawContent = result.choices?.[0]?.message?.content;
    if (!rawContent) {
      throw new Error('LLM returned an empty response.');
    }

    let parsedData = null;
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      parsedData = JSON.parse(jsonMatch[0]);
    } else {
      parsedData = JSON.parse(rawContent);
    }

    let generatedName = parsedData.name?.trim() || '';
    const normExisting = existingNames.map(n => n.toLowerCase());
    const normSurnames = existingNames.map(n => {
      const parts = n.split(/\s+/);
      return parts[parts.length - 1].toLowerCase();
    });

    // Check if LLM returned a duplicate name or duplicate surname
    const parts = generatedName.split(/\s+/);
    const genSurname = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
    if (!generatedName || normExisting.includes(generatedName.toLowerCase()) || (genSurname && normSurnames.includes(genSurname))) {
      console.log(`[analyzeAvatarWithLLM] LLM name "${generatedName}" conflicts with existing profiles. Generating unique replacement.`);
      const fallback = generateDiverseProfile(existingNames);
      generatedName = fallback.name;
    }

    return {
      name: generatedName,
      country: parsedData.country || 'India',
      age: typeof parsedData.age === 'number' ? parsedData.age : parseInt(parsedData.age, 10) || 24,
      bio: parsedData.bio || 'Living life in full color and timeless style.'
    };
  } catch (err) {
    console.warn(`[analyzeAvatarWithLLM] LLM analysis unavailable (${err.message}). Using diverse unique profile generator.`);
    return generateDiverseProfile(existingNames);
  }
}

/**
 * Extract the first frame of a video using ffmpeg or fallback to placeholder.
 * Returns the absolute path and relative URL of the extracted image.
 */
function extractVideoFirstFrame(videoPathOrUrl) {
  const uploadsDir = config.UPLOADS_DIR || config.UPLOAD_DIR || path.resolve(__dirname, '../../uploads');
  const thumbsDir = path.join(uploadsDir, 'thumbs');
  if (!fs.existsSync(thumbsDir)) {
    fs.mkdirSync(thumbsDir, { recursive: true });
  }

  // If remote URL, derive filename from URL
  let baseName = 'video_' + Date.now();
  let videoPath = videoPathOrUrl;
  const isRemote = videoPathOrUrl.startsWith('http://') || videoPathOrUrl.startsWith('https://');

  if (isRemote) {
    try {
      baseName = path.parse(new URL(videoPathOrUrl).pathname).name || baseName;
    } catch (e) {
      baseName = 'video_' + Date.now();
    }
  } else {
    videoPath = resolveFilePath(videoPathOrUrl);
    if (!videoPath) {
      console.warn(`Video file not found: ${videoPathOrUrl}`);
      return null;
    }
    baseName = path.parse(videoPath).name;
  }

  const frameFileName = `${baseName}_frame1.jpg`;
  const framePath = path.join(thumbsDir, frameFileName);

  if (fs.existsSync(framePath) && fs.statSync(framePath).size > 0) {
    return {
      filePath: framePath,
      url: `/uploads/thumbs/${frameFileName}`
    };
  }

  try {
    execSync(`ffmpeg -y -i "${videoPath}" -ss 00:00:00.500 -vframes 1 -q:v 2 "${framePath}"`, {
      stdio: 'ignore'
    });
  } catch (e) {
    try {
      execSync(`ffmpeg -y -i "${videoPath}" -vframes 1 -q:v 2 "${framePath}"`, {
        stdio: 'ignore'
      });
    } catch (err2) {
      if (isRemote) {
        // Fallback: download remote video to a temporary local file and extract frame
        const tempVideoPath = path.join(thumbsDir, `temp_dl_${Date.now()}_${baseName}.mp4`);
        try {
          execSync(`curl -s -L -o "${tempVideoPath}" "${videoPathOrUrl}"`, { stdio: 'ignore' });
          if (fs.existsSync(tempVideoPath) && fs.statSync(tempVideoPath).size > 0) {
            execSync(`ffmpeg -y -i "${tempVideoPath}" -vframes 1 -q:v 2 "${framePath}"`, { stdio: 'ignore' });
          }
        } catch (curlErr) {
          console.warn(`Remote video download/extraction fallback failed: ${curlErr.message}`);
        } finally {
          if (fs.existsSync(tempVideoPath)) {
            try { fs.unlinkSync(tempVideoPath); } catch (_) {}
          }
        }
      } else {
        console.warn(`ffmpeg failed to extract video frame for ${videoPath}:`, err2.message);
      }
    }
  }

  if (fs.existsSync(framePath) && fs.statSync(framePath).size > 0) {
    return {
      filePath: framePath,
      url: `/uploads/thumbs/${frameFileName}`
    };
  }

  return null;
}

let cachedGradioClient = null;
let cachedGradioToken = null;

async function getGradioFaceClient(token = '') {
  if (cachedGradioClient && cachedGradioToken === token) {
    return cachedGradioClient;
  }
  const { Client } = await import('@gradio/client');
  cachedGradioClient = await Client.connect('oxrynajtae/FaceComparision', token ? { hf_token: token } : {});
  cachedGradioToken = token;
  return cachedGradioClient;
}

/**
 * Extract 512-dim ArcFace face embedding using /detect_faces on Hugging Face Gradio Space.
 */
async function detectFaceEmbedding(imagePathOrUrl) {
  try {
    const { handle_file } = await import('@gradio/client');
    const settings = await getAISettings();
    const client = await getGradioFaceClient(settings.face_api_key);

    let inputTarget = imagePathOrUrl;
    if (typeof inputTarget === 'string' && !inputTarget.startsWith('http://') && !inputTarget.startsWith('https://')) {
      inputTarget = resolveFilePath(imagePathOrUrl) || imagePathOrUrl;
    }

    const res = await client.predict('/detect_faces', {
      img_path: handle_file(inputTarget)
    });

    if (!res || !res.data || !res.data[0]) {
      return { success: false, error: 'Empty response from detect_faces' };
    }

    const rawStr = res.data[0];
    if (typeof rawStr === 'string' && (rawStr.includes('No face detected') || rawStr.startsWith('❌'))) {
      return { success: false, error: rawStr, faces: [] };
    }

    const faces = typeof rawStr === 'string' ? JSON.parse(rawStr) : rawStr;
    if (!Array.isArray(faces) || faces.length === 0) {
      return { success: false, error: 'No faces detected in image', faces: [] };
    }

    // Select the face with highest detection score
    const bestFace = faces.reduce((prev, curr) => (curr.det_score > prev.det_score ? curr : prev), faces[0]);
    return {
      success: true,
      faceCount: faces.length,
      bestFace,
      embedding: bestFace.embedding,
      score: bestFace.det_score,
      bbox: bestFace.bbox
    };
  } catch (err) {
    return {
      success: false,
      error: `detect_faces failed: ${err.message}`
    };
  }
}

/**
 * Compute cosine similarity between two 512-dimensional embedding arrays.
 */
function computeCosineSimilarity(emb1, emb2) {
  if (!emb1 || !emb2 || emb1.length !== emb2.length) return 0;
  let dot = 0, norm1 = 0, norm2 = 0;
  for (let i = 0; i < emb1.length; i++) {
    dot += emb1[i] * emb2[i];
    norm1 += emb1[i] * emb1[i];
    norm2 += emb2[i] * emb2[i];
  }
  const denom = Math.sqrt(norm1) * Math.sqrt(norm2);
  if (denom === 0) return 0;
  return dot / denom;
}

/**
 * Compare two faces using either the Hugging Face Gradio Space or configured Face API.
 * Returns { success: boolean, similarity: number, percent: number, match: boolean, error?: string }
 */
async function compareFaces(image1PathOrUrl, image2PathOrUrl) {
  const settings = await getAISettings();
  const endpoint = (settings.face_api_endpoint || 'oxrynajtae/FaceComparision').trim();
  const isHF = !endpoint || endpoint === 'oxrynajtae/FaceComparision' || endpoint.includes('FaceComparision') || endpoint.includes('hf.space');

  if (isHF) {
    try {
      const { handle_file } = await import('@gradio/client');
      const client = await getGradioFaceClient(settings.face_api_key);

      let p1 = image1PathOrUrl;
      if (typeof p1 === 'string' && !p1.startsWith('http://') && !p1.startsWith('https://')) {
        p1 = resolveFilePath(p1) || p1;
      }
      let p2 = image2PathOrUrl;
      if (typeof p2 === 'string' && !p2.startsWith('http://') && !p2.startsWith('https://')) {
        p2 = resolveFilePath(p2) || p2;
      }

      const res = await client.predict('/compare_faces', {
        ref_image_path: handle_file(p1),
        target_image_path: handle_file(p2)
      });

      const outputStr = res?.data?.[0] || '';
      if (outputStr.includes('No face detected') || outputStr.startsWith('❌')) {
        return {
          success: false,
          error: outputStr,
          percent: 0,
          similarity: 0,
          match: false
        };
      }

      const match = outputStr.match(/Similarity Score:\s*([\d\.]+)/i);
      if (match) {
        const score = parseFloat(match[1]);
        const percent = Math.max(0, Math.min(100, Math.round(score * 1000) / 10));
        return {
          success: true,
          similarity: score,
          percent,
          match: percent >= (settings.face_consistency_threshold || 60),
          raw: outputStr
        };
      }

      return {
        success: true,
        similarity: 0,
        percent: 0,
        match: false,
        raw: outputStr
      };
    } catch (err) {
      console.warn('[compareFaces] Hugging Face Space compare failed:', err.message);
      return {
        success: false,
        error: `Gradio face comparison failed: ${err.message}`
      };
    }
  }

  // Legacy/Custom HTTP API fallback
  const dataUrl1 = await imageInputToDataUrl(image1PathOrUrl);
  const dataUrl2 = await imageInputToDataUrl(image2PathOrUrl);

  if (!dataUrl1 || !dataUrl2) {
    return {
      success: false,
      error: `One or both image files could not be located (${image1PathOrUrl}, ${image2PathOrUrl})`
    };
  }

  if (!settings.face_api_endpoint) {
    return {
      success: false,
      error: 'Face recognition API endpoint is not configured in AI settings.'
    };
  }

  let httpEndpoint = settings.face_api_endpoint.trim();
  if (httpEndpoint.endsWith('/')) {
    httpEndpoint = httpEndpoint.slice(0, -1);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (settings.face_api_key && settings.face_api_key.trim().length > 0) {
    headers['Authorization'] = `Bearer ${settings.face_api_key.trim()}`;
  }

  try {
    // If endpoint ends with /embed, fetch embeddings individually and compute cosine similarity
    if (httpEndpoint.endsWith('/embed')) {
      const res1 = await fetch(httpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ image: dataUrl1 })
      });
      const res2 = await fetch(httpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ image: dataUrl2 })
      });
      if (!res1.ok || !res2.ok) {
        throw new Error(`Embedding API failed with status ${res1.status} / ${res2.status}`);
      }
      const data1 = await res1.json();
      const data2 = await res2.json();
      const emb1 = data1.embedding || data1.embeddings?.[0];
      const emb2 = data2.embedding || data2.embeddings?.[0];
      if (!emb1 || !emb2 || emb1.length !== emb2.length) {
        throw new Error('Valid embeddings could not be generated for comparison.');
      }
      // Compute cosine similarity
      let dot = 0, norm1 = 0, norm2 = 0;
      for (let i = 0; i < emb1.length; i++) {
        dot += emb1[i] * emb2[i];
        norm1 += emb1[i] * emb1[i];
        norm2 += emb2[i] * emb2[i];
      }
      const similarity = dot / (Math.sqrt(norm1) * Math.sqrt(norm2));
      const percent = Math.max(0, Math.min(100, Math.round(similarity * 1000) / 10));
      return {
        success: true,
        similarity,
        percent,
        match: percent >= (settings.face_consistency_threshold || 60)
      };
    }

    // Default pairwise comparison (/verify, /match, or root endpoint)
    let verifyUrl = httpEndpoint;
    if (!verifyUrl.endsWith('/verify') && !verifyUrl.endsWith('/match')) {
      verifyUrl = `${verifyUrl}/verify`;
    }

    const response = await fetch(verifyUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        image1: dataUrl1,
        image2: dataUrl2
      })
    });

    if (!response.ok) {
      if (response.status === 404 && verifyUrl.endsWith('/verify')) {
        const fallbackRes = await fetch(httpEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            image1: dataUrl1,
            image2: dataUrl2
          })
        });
        if (fallbackRes.ok) {
          const fbData = await fallbackRes.json();
          return parseFaceApiResponse(fbData, settings);
        }
      }
      const errText = await response.text().catch(() => '');
      throw new Error(`Face API HTTP ${response.status}: ${errText.slice(0, 200)}`);
    }

    const data = await response.json();
    return parseFaceApiResponse(data, settings);
  } catch (err) {
    return {
      success: false,
      error: `Face comparison API request failed: ${err.message}`
    };
  }
}

/**
 * Standardize various face API response formats into a percentage score.
 */
function parseFaceApiResponse(data, settings) {
  let percent = 0;
  if (typeof data.percent === 'number') {
    percent = data.percent;
  } else if (typeof data.similarity === 'number') {
    percent = data.similarity <= 1.0 ? data.similarity * 100 : data.similarity;
  } else if (typeof data.score === 'number') {
    percent = data.score <= 1.0 ? data.score * 100 : data.score;
  } else if (typeof data.distance === 'number') {
    const sim = Math.max(0, 1 - (data.distance / 1.2));
    percent = sim * 100;
  }

  percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));

  return {
    success: true,
    percent,
    similarity: percent / 100,
    match: percent >= (settings.face_consistency_threshold || 60),
    raw: data
  };
}

module.exports = {
  getAISettings,
  updateAISettings,
  resolveFilePath,
  fileToDataUrl,
  imageInputToDataUrl,
  analyzeAvatarWithLLM,
  extractVideoFirstFrame,
  compareFaces,
  detectFaceEmbedding,
  computeCosineSimilarity,
  getGradioFaceClient
};
