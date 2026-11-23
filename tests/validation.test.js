/**
 * Unit tests for validation schemas
 */
const { describe, it, beforeEach, mock } = require('node:test');
const assert = require('node:assert');

// Import Zod schema definitions (we'll define them inline for testing)
const registerSchema = {
  type: 'object',
  fields: {
    username: { min: 3, max: 30, pattern: /^[a-zA-Z0-9_]+$/ },
    email: { type: 'email' },
    password: { min: 8, max: 100 },
    display_name: { max: 100, optional: true }
  }
};

const loginSchema = {
  type: 'object',
  fields: {
    email: { type: 'email' },
    password: { min: 1 }
  }
};

const updateProfileSchema = {
  type: 'object',
  fields: {
    display_name: { max: 100, optional: true },
    bio: { max: 500, optional: true }
  }
};

const commentSchema = {
  type: 'object',
  fields: {
    content: { min: 1, max: 1000 }
  }
};

// Validation helper functions (simulating Zod behavior)
function validateRegister(data) {
  const errors = [];
  
  if (!data.username || typeof data.username !== 'string') {
    errors.push('username is required');
  } else if (data.username.length < 3) {
    errors.push('username must be at least 3 characters');
  } else if (data.username.length > 30) {
    errors.push('username must be at most 30 characters');
  } else if (!/^[a-zA-Z0-9_]+$/.test(data.username)) {
    errors.push('username can only contain letters, numbers, and underscores');
  }
  
  if (!data.email || typeof data.email !== 'string') {
    errors.push('email is required');
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    errors.push('invalid email format');
  }
  
  if (!data.password || typeof data.password !== 'string') {
    errors.push('password is required');
  } else if (data.password.length < 8) {
    errors.push('password must be at least 8 characters');
  } else if (data.password.length > 100) {
    errors.push('password must be at most 100 characters');
  }
  
  if (data.display_name !== undefined) {
    if (typeof data.display_name !== 'string') {
      errors.push('display_name must be a string');
    } else if (data.display_name.length > 100) {
      errors.push('display_name must be at most 100 characters');
    }
  }
  
  return { success: errors.length === 0, errors };
}

function validateLogin(data) {
  const errors = [];
  
  if (!data.email || typeof data.email !== 'string') {
    errors.push('email is required');
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    errors.push('invalid email format');
  }
  
  if (!data.password || typeof data.password !== 'string') {
    errors.push('password is required');
  } else if (data.password.length < 1) {
    errors.push('password cannot be empty');
  }
  
  return { success: errors.length === 0, errors };
}

function validateUpdateProfile(data) {
  const errors = [];
  
  if (data.display_name !== undefined) {
    if (typeof data.display_name !== 'string') {
      errors.push('display_name must be a string');
    } else if (data.display_name.length > 100) {
      errors.push('display_name must be at most 100 characters');
    }
  }
  
  if (data.bio !== undefined) {
    if (typeof data.bio !== 'string') {
      errors.push('bio must be a string');
    } else if (data.bio.length > 500) {
      errors.push('bio must be at most 500 characters');
    }
  }
  
  return { success: errors.length === 0, errors };
}

function validateComment(data) {
  const errors = [];
  
  if (!data.content || typeof data.content !== 'string') {
    errors.push('content is required');
  } else if (data.content.length < 1) {
    errors.push('content must be at least 1 character');
  } else if (data.content.length > 1000) {
    errors.push('content must be at most 1000 characters');
  }
  
  return { success: errors.length === 0, errors };
}

// ============================================
// REGISTER SCHEMA TESTS
// ============================================
describe('Register Schema Validation', () => {
  describe('Valid inputs', () => {
    it('should accept valid registration data', () => {
      const validData = {
        username: 'testuser',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(validData);
      assert.strictEqual(result.success, true, 'Valid data should pass');
      assert.strictEqual(result.errors.length, 0);
    });

    it('should accept registration with display_name', () => {
      const validData = {
        username: 'testuser',
        email: 'test@example.com',
        password: 'password123',
        display_name: 'Test User'
      };
      const result = validateRegister(validData);
      assert.strictEqual(result.success, true);
    });

    it('should accept username with underscores', () => {
      const validData = {
        username: 'test_user_123',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(validData);
      assert.strictEqual(result.success, true);
    });

    it('should accept username with numbers', () => {
      const validData = {
        username: 'user123',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(validData);
      assert.strictEqual(result.success, true);
    });

    it('should accept maximum length username (30 chars)', () => {
      const validData = {
        username: 'a'.repeat(30),
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(validData);
      assert.strictEqual(result.success, true);
    });

    it('should accept minimum length username (3 chars)', () => {
      const validData = {
        username: 'abc',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(validData);
      assert.strictEqual(result.success, true);
    });
  });

  describe('Invalid username', () => {
    it('should reject username shorter than 3 characters', () => {
      const invalidData = {
        username: 'ab',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('at least 3 characters')));
    });

    it('should reject username longer than 30 characters', () => {
      const invalidData = {
        username: 'a'.repeat(31),
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('at most 30 characters')));
    });

    it('should reject username with special characters', () => {
      const invalidData = {
        username: 'test@user',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('only contain letters')));
    });

    it('should reject username with spaces', () => {
      const invalidData = {
        username: 'test user',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject username with hyphens', () => {
      const invalidData = {
        username: 'test-user',
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject missing username', () => {
      const invalidData = {
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('username is required')));
    });
  });

  describe('Invalid email', () => {
    it('should reject invalid email format', () => {
      const invalidData = {
        username: 'testuser',
        email: 'not-an-email',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('invalid email')));
    });

    it('should reject email without @', () => {
      const invalidData = {
        username: 'testuser',
        email: 'testexample.com',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject email without domain', () => {
      const invalidData = {
        username: 'testuser',
        email: 'test@',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject missing email', () => {
      const invalidData = {
        username: 'testuser',
        password: 'password123'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('email is required')));
    });
  });

  describe('Invalid password', () => {
    it('should reject password shorter than 8 characters', () => {
      const invalidData = {
        username: 'testuser',
        email: 'test@example.com',
        password: 'short'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('at least 8 characters')));
    });

    it('should reject password longer than 100 characters', () => {
      const invalidData = {
        username: 'testuser',
        email: 'test@example.com',
        password: 'a'.repeat(101)
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('at most 100 characters')));
    });

    it('should reject missing password', () => {
      const invalidData = {
        username: 'testuser',
        email: 'test@example.com'
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('password is required')));
    });
  });

  describe('Invalid display_name', () => {
    it('should reject display_name longer than 100 characters', () => {
      const invalidData = {
        username: 'testuser',
        email: 'test@example.com',
        password: 'password123',
        display_name: 'a'.repeat(101)
      };
      const result = validateRegister(invalidData);
      assert.strictEqual(result.success, false);
      assert.ok(result.errors.some(e => e.includes('display_name') && e.includes('at most 100')));
    });
  });
});

// ============================================
// LOGIN SCHEMA TESTS
// ============================================
describe('Login Schema Validation', () => {
  describe('Valid inputs', () => {
    it('should accept valid login data', () => {
      const validData = {
        email: 'test@example.com',
        password: 'password123'
      };
      const result = validateLogin(validData);
      assert.strictEqual(result.success, true);
    });

    it('should accept single character password', () => {
      const validData = {
        email: 'test@example.com',
        password: 'a'
      };
      const result = validateLogin(validData);
      assert.strictEqual(result.success, true);
    });
  });

  describe('Invalid inputs', () => {
    it('should reject invalid email', () => {
      const invalidData = {
        email: 'not-valid',
        password: 'password123'
      };
      const result = validateLogin(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject empty password', () => {
      const invalidData = {
        email: 'test@example.com',
        password: ''
      };
      const result = validateLogin(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject missing email', () => {
      const invalidData = {
        password: 'password123'
      };
      const result = validateLogin(invalidData);
      assert.strictEqual(result.success, false);
    });

    it('should reject missing password', () => {
      const invalidData = {
        email: 'test@example.com'
      };
      const result = validateLogin(invalidData);
      assert.strictEqual(result.success, false);
    });
  });
});

// ============================================
// UPDATE PROFILE SCHEMA TESTS
// ============================================
describe('Update Profile Schema Validation', () => {
  describe('Valid inputs', () => {
    it('should accept empty object', () => {
      const result = validateUpdateProfile({});
      assert.strictEqual(result.success, true);
    });

    it('should accept valid display_name', () => {
      const result = validateUpdateProfile({ display_name: 'New Name' });
      assert.strictEqual(result.success, true);
    });

    it('should accept valid bio', () => {
      const result = validateUpdateProfile({ bio: 'This is my bio' });
      assert.strictEqual(result.success, true);
    });

    it('should accept both fields', () => {
      const result = validateUpdateProfile({
        display_name: 'New Name',
        bio: 'My bio text'
      });
      assert.strictEqual(result.success, true);
    });
  });

  describe('Invalid inputs', () => {
    it('should reject display_name longer than 100 chars', () => {
      const result = validateUpdateProfile({
        display_name: 'a'.repeat(101)
      });
      assert.strictEqual(result.success, false);
    });

    it('should reject bio longer than 500 chars', () => {
      const result = validateUpdateProfile({
        bio: 'a'.repeat(501)
      });
      assert.strictEqual(result.success, false);
    });
  });
});

// ============================================
// COMMENT SCHEMA TESTS
// ============================================
describe('Comment Schema Validation', () => {
  describe('Valid inputs', () => {
    it('should accept valid comment', () => {
      const result = validateComment({ content: 'Great post!' });
      assert.strictEqual(result.success, true);
    });

    it('should accept single character comment', () => {
      const result = validateComment({ content: '!' });
      assert.strictEqual(result.success, true);
    });

    it('should accept maximum length comment (1000 chars)', () => {
      const result = validateComment({ content: 'a'.repeat(1000) });
      assert.strictEqual(result.success, true);
    });
  });

  describe('Invalid inputs', () => {
    it('should reject empty content', () => {
      const result = validateComment({ content: '' });
      assert.strictEqual(result.success, false);
    });

    it('should reject missing content', () => {
      const result = validateComment({});
      assert.strictEqual(result.success, false);
    });

    it('should reject content longer than 1000 chars', () => {
      const result = validateComment({ content: 'a'.repeat(1001) });
      assert.strictEqual(result.success, false);
    });
  });
});

console.log('✅ Validation tests loaded successfully');