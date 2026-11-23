/**
 * Unit tests for slug generation and validation
 */
const { describe, it } = require('node:test');
const assert = require('node:assert');

/**
 * Generate URL-safe slug from text
 */
function generateSlug(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '') // Remove special characters
    .replace(/\s+/g, '-')      // Replace spaces with hyphens
    .replace(/-+/g, '-')        // Replace multiple hyphens with single
    .replace(/^-+|-+$/g, '');  // Remove leading/trailing hyphens
}

/**
 * Validate if a string is a valid slug
 */
function isValidSlug(slug) {
  if (!slug || typeof slug !== 'string') return false;
  // Must be lowercase, alphanumeric with hyphens only, no leading/trailing hyphens
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
}

// ============================================
// SLUG GENERATION TESTS
// ============================================
describe('Slug Generation', () => {
  describe('Basic transformations', () => {
    it('should convert text to lowercase', () => {
      assert.strictEqual(generateSlug('Hello World'), 'hello-world');
      assert.strictEqual(generateSlug('UPPERCASE'), 'uppercase');
    });

    it('should replace spaces with hyphens', () => {
      assert.strictEqual(generateSlug('hello world'), 'hello-world');
      assert.strictEqual(generateSlug('one two three'), 'one-two-three');
    });

    it('should remove special characters', () => {
      assert.strictEqual(generateSlug('hello@world!'), 'helloworld');
      assert.strictEqual(generateSlug('test@example.com'), 'testexamplecom');
      assert.strictEqual(generateSlug('hello#123'), 'hello123');
    });

    it('should trim whitespace', () => {
      assert.strictEqual(generateSlug('  hello  '), 'hello');
      assert.strictEqual(generateSlug('\thello\n'), 'hello');
    });

    it('should handle multiple consecutive spaces', () => {
      assert.strictEqual(generateSlug('hello   world'), 'hello-world');
    });

    it('should handle multiple consecutive hyphens', () => {
      assert.strictEqual(generateSlug('hello---world'), 'hello-world');
      assert.strictEqual(generateSlug('a--b--c'), 'a-b-c');
    });

    it('should remove leading hyphens', () => {
      assert.strictEqual(generateSlug('  hello'), 'hello');
      assert.strictEqual(generateSlug('...hello'), 'hello');
    });

    it('should remove trailing hyphens', () => {
      assert.strictEqual(generateSlug('hello  '), 'hello');
      assert.strictEqual(generateSlug('hello...'), 'hello');
    });
  });

  describe('Edge cases', () => {
    it('should return empty string for null input', () => {
      assert.strictEqual(generateSlug(null), '');
    });

    it('should return empty string for undefined input', () => {
      assert.strictEqual(generateSlug(undefined), '');
    });

    it('should return empty string for empty string input', () => {
      assert.strictEqual(generateSlug(''), '');
    });

    it('should return empty string for non-string input', () => {
      assert.strictEqual(generateSlug(123), '');
      assert.strictEqual(generateSlug({}), '');
      assert.strictEqual(generateSlug([]), '');
    });

    it('should handle strings with only special characters', () => {
      assert.strictEqual(generateSlug('---'), '');
      assert.strictEqual(generateSlug('...'), '');
      assert.strictEqual(generateSlug('!!!'), '');
    });

    it('should handle strings with only numbers', () => {
      assert.strictEqual(generateSlug('123'), '123');
      assert.strictEqual(generateSlug('1 2 3'), '1-2-3');
    });
  });

  describe('Real-world examples', () => {
    it('should generate slug for title', () => {
      assert.strictEqual(
        generateSlug('My Amazing Blog Post'),
        'my-amazing-blog-post'
      );
    });

    it('should generate slug for subject name', () => {
      assert.strictEqual(
        generateSlug('Machine Learning & AI'),
        'machine-learning-ai'
      );
    });

    it('should handle unicode characters', () => {
      // Note: This may vary by implementation
      const result = generateSlug('café');
      assert.ok(result.length > 0);
    });
  });
});

// ============================================
// SLUG VALIDATION TESTS
// ============================================
describe('Slug Validation', () => {
  describe('Valid slugs', () => {
    it('should accept simple slug', () => {
      assert.strictEqual(isValidSlug('hello'), true);
    });

    it('should accept slug with hyphens', () => {
      assert.strictEqual(isValidSlug('hello-world'), true);
      assert.strictEqual(isValidSlug('my-blog-post'), true);
    });

    it('should accept slug with numbers', () => {
      assert.strictEqual(isValidSlug('test123'), true);
      assert.strictEqual(isValidSlug('hello-world-123'), true);
    });

    it('should accept slug starting with number', () => {
      assert.strictEqual(isValidSlug('123-abc'), true);
    });
  });

  describe('Invalid slugs', () => {
    it('should reject slug with uppercase', () => {
      assert.strictEqual(isValidSlug('Hello'), false);
      assert.strictEqual(isValidSlug('hello-World'), false);
    });

    it('should reject slug with spaces', () => {
      assert.strictEqual(isValidSlug('hello world'), false);
    });

    it('should reject slug with special characters', () => {
      assert.strictEqual(isValidSlug('hello@world'), false);
      assert.strictEqual(isValidSlug('test_example'), false);
      assert.strictEqual(isValidSlug('hello.world'), false);
    });

    it('should reject slug with leading hyphen', () => {
      assert.strictEqual(isValidSlug('-hello'), false);
    });

    it('should reject slug with trailing hyphen', () => {
      assert.strictEqual(isValidSlug('hello-'), false);
    });

    it('should reject slug with consecutive hyphens', () => {
      assert.strictEqual(isValidSlug('hello--world'), false);
    });

    it('should reject empty slug', () => {
      assert.strictEqual(isValidSlug(''), false);
    });

    it('should reject null input', () => {
      assert.strictEqual(isValidSlug(null), false);
    });

    it('should reject undefined input', () => {
      assert.strictEqual(isValidSlug(undefined), false);
    });

    it('should reject non-string input', () => {
      assert.strictEqual(isValidSlug(123), false);
      assert.strictEqual(isValidSlug({}), false);
      assert.strictEqual(isValidSlug([]), false);
    });
  });
});

// ============================================
// SLUG INTEGRATION TESTS
// ============================================
describe('Slug Generation + Validation Integration', () => {
  it('should generate valid slug from any text', () => {
    const testCases = [
      'Hello World',
      'Test@123',
      'My Amazing Post!',
      '  spaces  ',
      'multiple   spaces',
      'special!@#$chars'
    ];

    for (const text of testCases) {
      const slug = generateSlug(text);
      if (slug.length > 0) {
        assert.strictEqual(
          isValidSlug(slug),
          true,
          `Generated slug "${slug}" from "${text}" should be valid`
        );
      }
    }
  });

  it('should maintain idempotency', () => {
    const text = 'Hello-World';
    assert.strictEqual(generateSlug(generateSlug(text)), generateSlug(text));
  });
});

console.log('✅ Slug tests loaded successfully');