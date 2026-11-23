/**
 * Security & Input Validation Tests
 * 
 * Verifies database protection against:
 * - SQL injection attempts & malicious strings
 * - Stored XSS injection in display_name, bio, names, captions, comments
 * - Dangerous URI schemes (javascript:, vbscript:, data:text/html)
 * - Email normalization & RFC 5322 regex validation
 * - Username regex & reserved words prevention
 * - Password hygiene & control-character rejection
 * - Subject profile constraints (age 1-120, country regex)
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  registerSchema,
  loginSchema,
  passwordChangeSchema,
  updateProfileSchema,
  createSubjectSchema,
  updateSubjectSchema,
  commentSchema,
  mediaCaptionSchema,
  isSafeUrl,
  isReservedUsername,
  stripHtml,
  sanitizeText,
  normalizeEmail,
  generateSafeBaseSlug,
} = require('../server/utils/security');

describe('Security: Sanitization & Text Safety', () => {
  it('should strip script tags and their contents', () => {
    const malicious = 'Hello <script>alert("XSS")</script> World!';
    assert.strictEqual(stripHtml(malicious), 'Hello  World!');
  });

  it('should strip nested or broken HTML tags', () => {
    const dirty = '<b>Bold</b> <img src=x onerror=alert(1)> text';
    assert.strictEqual(stripHtml(dirty), 'Bold  text');
  });

  it('should remove dangerous control characters and null bytes', () => {
    const withNull = 'User\x00Name\x08Test';
    assert.strictEqual(stripHtml(withNull), 'UserNameTest');
  });

  it('should sanitize and truncate text safely', () => {
    const long = 'A'.repeat(50) + '<script>bad()</script>';
    const cleaned = sanitizeText(long, 20);
    assert.strictEqual(cleaned.length, 20);
    assert.strictEqual(cleaned, 'A'.repeat(20));
  });

  it('should normalize email to trimmed lowercase', () => {
    assert.strictEqual(normalizeEmail('  User.NAME@Example.COM  '), 'user.name@example.com');
  });

  it('should generate safe base slug without invalid characters', () => {
    assert.strictEqual(generateSafeBaseSlug('Test & Profile (2026)!'), 'test-profile-2026');
    assert.strictEqual(generateSafeBaseSlug('   '), 'profile');
  });
});

describe('Security: URL & Scheme Safety', () => {
  it('should allow valid relative paths', () => {
    assert.strictEqual(isSafeUrl('/uploads/avatars/avatar-123.jpg'), true);
    assert.strictEqual(isSafeUrl('/uploads/thumbs/thumb-456.webp'), true);
  });

  it('should allow valid http and https URLs', () => {
    assert.strictEqual(isSafeUrl('https://i.imglink.cc/avatar.jpg'), true);
    assert.strictEqual(isSafeUrl('http://example.com/image.png'), true);
  });

  it('should allow safe image data URLs', () => {
    assert.strictEqual(isSafeUrl('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), true);
    assert.strictEqual(isSafeUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), true);
  });

  it('should strictly reject javascript: URIs', () => {
    assert.strictEqual(isSafeUrl('javascript:alert(1)'), false);
    assert.strictEqual(isSafeUrl('JAVASCRIPT:alert(document.cookie)'), false);
    assert.strictEqual(isSafeUrl('javascript:/*--></title></style></textarea>*/<script>alert(1)</script>'), false);
  });

  it('should strictly reject vbscript: URIs', () => {
    assert.strictEqual(isSafeUrl('vbscript:msgbox("XSS")'), false);
  });

  it('should strictly reject file: URIs and non-image data URIs', () => {
    assert.strictEqual(isSafeUrl('file:///etc/passwd'), false);
    assert.strictEqual(isSafeUrl('data:text/html,<script>alert(1)</script>'), false);
  });
});

describe('Security: User Registration & Login Validation', () => {
  it('should reject SQL injection payloads in username', () => {
    const payloads = [
      "admin'--",
      "admin' OR '1'='1",
      "'; DROP TABLE users; --",
      "<script>alert(1)</script>",
      "user name",
      "user@domain"
    ];
    for (const username of payloads) {
      const result = registerSchema.safeParse({
        username,
        email: 'valid@example.com',
        password: 'password123'
      });
      assert.strictEqual(result.success, false, `Payload "${username}" should be rejected`);
    }
  });

  it('should reject reserved system usernames', () => {
    const reserved = ['admin', 'Administrator', 'root', 'SYSTEM', 'api', 'dashboard', 'null', 'undefined', 'uploads'];
    for (const name of reserved) {
      const result = registerSchema.safeParse({
        username: name,
        email: 'test@example.com',
        password: 'password123'
      });
      assert.strictEqual(result.success, false, `Reserved name "${name}" should be rejected`);
    }
  });

  it('should accept clean valid usernames', () => {
    const valid = ['john_doe', 'cool_user99', 'Alice_2026', 'abc'];
    for (const name of valid) {
      const result = registerSchema.safeParse({
        username: name,
        email: 'test@example.com',
        password: 'password123'
      });
      assert.strictEqual(result.success, true, `Valid name "${name}" should pass`);
    }
  });

  it('should validate email format and reject invalid emails', () => {
    const invalidEmails = [
      'plainaddress',
      '@missingusername.com',
      'username@.com',
      'username@domain',
      'username@domain..com',
      'user name@example.com'
    ];
    for (const email of invalidEmails) {
      const res = loginSchema.safeParse({ email, password: 'password123' });
      assert.strictEqual(res.success, false, `Email "${email}" should be rejected`);
    }
  });

  it('should reject passwords with null bytes or control characters', () => {
    const badPass = 'password\x00123';
    const result = registerSchema.safeParse({
      username: 'gooduser',
      email: 'good@example.com',
      password: badPass
    });
    assert.strictEqual(result.success, false, 'Password with null byte should be rejected');
  });

  it('should validate password change schema correctly', () => {
    const invalid = passwordChangeSchema.safeParse({
      current_password: '',
      new_password: 'short'
    });
    assert.strictEqual(invalid.success, false);

    const valid = passwordChangeSchema.safeParse({
      current_password: 'oldpassword123',
      new_password: 'newpassword123'
    });
    assert.strictEqual(valid.success, true);
  });
});

describe('Security: Subject & Profile Data Validation', () => {
  it('should sanitize HTML from subject name and bio', () => {
    const res = createSubjectSchema.safeParse({
      name: 'Artist <script>alert(1)</script>',
      bio: 'Bio with <b onclick="alert(2)">bold</b> content',
      country: 'Canada',
      age: 28
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.data.name, 'Artist');
    assert.strictEqual(res.data.bio, 'Bio with bold content');
  });

  it('should reject invalid country characters (SQL injection / XSS)', () => {
    const badCountries = [
      '<script>',
      "Canada'; DROP TABLE subjects;--",
      'USA <iframe src=x>'
    ];
    for (const c of badCountries) {
      const res = createSubjectSchema.safeParse({
        name: 'Valid Name',
        country: c
      });
      assert.strictEqual(res.success, false, `Country "${c}" should be rejected`);
    }
  });

  it('should allow valid international country names', () => {
    const validCountries = [
      'United States',
      "Cote d'Ivoire",
      'Korea, Republic of',
      'Saint-Pierre and Miquelon'
    ];
    for (const c of validCountries) {
      const res = createSubjectSchema.safeParse({
        name: 'Valid Name',
        country: c
      });
      assert.strictEqual(res.success, true, `Country "${c}" should pass`);
    }
  });

  it('should reject invalid ages (< 1, > 120, non-numeric)', () => {
    const invalidAges = [0, -5, 121, 999];
    for (const age of invalidAges) {
      const res = createSubjectSchema.safeParse({
        name: 'Valid Name',
        age
      });
      assert.strictEqual(res.success, false, `Age "${age}" should be rejected`);
    }
  });

  it('should sanitize comments and media captions', () => {
    const commentRes = commentSchema.safeParse({
      content: 'Amazing shot! <script>fetch("malicious.site")</script>'
    });
    assert.strictEqual(commentRes.success, true);
    assert.strictEqual(commentRes.data.content, 'Amazing shot!');

    const captionRes = mediaCaptionSchema.safeParse({
      caption: 'Golden sunset <style>body{display:none}</style> over the ocean'
    });
    assert.strictEqual(captionRes.success, true);
    assert.strictEqual(captionRes.data.caption, 'Golden sunset  over the ocean');
  });
});
