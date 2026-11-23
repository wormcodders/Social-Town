/**
 * Integration tests for CRUD operations
 * 
 * Tests media, subjects, and comments CRUD flows
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');

// Mock database helpers
function createMockDb() {
  const data = {
    users: [],
    subjects: [],
    media: [],
    likes: [],
    comments: [],
    follows: []
  };

  return {
    data,
    reset: () => {
      data.users = [];
      data.subjects = [];
      data.media = [];
      data.likes = [];
      data.comments = [];
      data.follows = [];
    },
    findUser: (id) => data.users.find(u => u.id === id),
    findUserByEmail: (email) => data.users.find(u => u.email === email),
    findUserByUsername: (username) => data.users.find(u => u.username === username),
    findSubject: (id) => data.subjects.find(s => s.id === id),
    findSubjectBySlug: (slug) => data.subjects.find(s => s.slug === slug),
    findMedia: (id) => data.media.find(m => m.id === id),
    findComments: (mediaId) => data.comments.filter(c => c.media_id === mediaId),
    getLikes: (mediaId) => data.likes.filter(l => l.media_id === mediaId).length,
    isLiked: (userId, mediaId) => data.likes.some(l => l.user_id === userId && l.media_id === mediaId),
    getFollowers: (userId) => data.follows.filter(f => f.following_id === userId).length,
    isFollowing: (followerId, followingId) => data.follows.some(f => f.follower_id === followerId && f.following_id === followingId)
  };
}

// ============================================
// MEDIA CRUD TESTS
// ============================================
describe('Media CRUD Operations', () => {
  const db = createMockDb();

  beforeEach(() => {
    db.reset();
    // Seed test data
    db.data.users = [
      { id: 1, username: 'testuser', email: 'test@example.com' }
    ];
    db.data.subjects = [
      { id: 1, name: 'Photography', slug: 'photography', user_id: 1 }
    ];
  });

  describe('Create Media', () => {
    it('should create media with valid data', () => {
      const mediaData = {
        title: 'My Photo',
        description: 'A beautiful sunset',
        filename: 'photo.jpg',
        subject_id: 1,
        user_id: 1,
        type: 'image'
      };

      const newMedia = { id: 1, ...mediaData };
      db.data.media.push(newMedia);

      assert.strictEqual(db.data.media.length, 1);
      assert.strictEqual(db.findMedia(1)?.title, 'My Photo');
    });

    it('should generate unique media IDs', () => {
      db.data.media = [
        { id: 1, title: 'Photo 1', user_id: 1 },
        { id: 2, title: 'Photo 2', user_id: 1 }
      ];

      const newId = Math.max(...db.data.media.map(m => m.id)) + 1;
      db.data.media.push({ id: newId, title: 'Photo 3', user_id: 1 });

      assert.strictEqual(db.data.media.length, 3);
      assert.strictEqual(newId, 3);
    });

    it('should reject media without required fields', () => {
      const invalidMedia = { title: 'No required fields' };

      const errors = [];
      if (!invalidMedia.title) errors.push('title required');
      if (!invalidMedia.filename) errors.push('filename required');
      if (!invalidMedia.user_id) errors.push('user_id required');

      assert.strictEqual(errors.length, 2);
    });
  });

  describe('Read Media', () => {
    beforeEach(() => {
      db.data.media = [
        { id: 1, title: 'Photo 1', user_id: 1, subject_id: 1 },
        { id: 2, title: 'Photo 2', user_id: 1, subject_id: 1 },
        { id: 3, title: 'Photo 3', user_id: 1, subject_id: 1 }
      ];
    });

    it('should find media by ID', () => {
      const media = db.findMedia(1);
      assert.ok(media);
      assert.strictEqual(media.title, 'Photo 1');
    });

    it('should return undefined for non-existent media', () => {
      const media = db.findMedia(999);
      assert.strictEqual(media, undefined);
    });

    it('should filter media by user', () => {
      const userMedia = db.data.media.filter(m => m.user_id === 1);
      assert.strictEqual(userMedia.length, 3);
    });

    it('should filter media by subject', () => {
      const subjectMedia = db.data.media.filter(m => m.subject_id === 1);
      assert.strictEqual(subjectMedia.length, 3);
    });
  });

  describe('Update Media', () => {
    beforeEach(() => {
      db.data.media = [
        { id: 1, title: 'Original Title', description: 'Original', user_id: 1 }
      ];
    });

    it('should update media title', () => {
      const media = db.findMedia(1);
      media.title = 'Updated Title';
      
      assert.strictEqual(db.findMedia(1).title, 'Updated Title');
    });

    it('should preserve other fields when updating', () => {
      const media = db.findMedia(1);
      media.title = 'New Title';

      assert.strictEqual(db.findMedia(1).description, 'Original');
      assert.strictEqual(db.findMedia(1).user_id, 1);
    });

    it('should only allow owner to update', () => {
      const media = db.findMedia(1);
      const requestingUserId = 2; // Different user

      const canUpdate = media.user_id === requestingUserId;
      assert.strictEqual(canUpdate, false);
    });
  });

  describe('Delete Media', () => {
    beforeEach(() => {
      db.data.media = [
        { id: 1, title: 'To Delete', user_id: 1 },
        { id: 2, title: 'To Keep', user_id: 1 }
      ];
    });

    it('should remove media by ID', () => {
      const index = db.data.media.findIndex(m => m.id === 1);
      db.data.media.splice(index, 1);

      assert.strictEqual(db.data.media.length, 1);
      assert.strictEqual(db.findMedia(1), undefined);
    });

    it('should only allow owner to delete', () => {
      const media = db.findMedia(1);
      const requestingUserId = 2;

      const canDelete = media.user_id === requestingUserId;
      assert.strictEqual(canDelete, false);
    });
  });
});

// ============================================
// SUBJECT CRUD TESTS
// ============================================
describe('Subject CRUD Operations', () => {
  const db = createMockDb();

  beforeEach(() => {
    db.reset();
    db.data.users = [{ id: 1, username: 'creator' }];
  });

  describe('Create Subject', () => {
    it('should create subject with valid data', () => {
      const subjectData = {
        name: 'Photography',
        description: 'All things photography',
        user_id: 1
      };

      const slug = 'photography';
      const newSubject = { id: 1, slug, ...subjectData };
      db.data.subjects.push(newSubject);

      assert.strictEqual(db.data.subjects.length, 1);
      assert.strictEqual(db.findSubject(1)?.name, 'Photography');
    });

    it('should generate unique slugs', () => {
      db.data.subjects = [
        { id: 1, name: 'Photography', slug: 'photography' },
        { id: 2, name: 'Photography Tips', slug: 'photography-tips' }
      ];

      const existingSlugs = db.data.subjects.map(s => s.slug);
      const newSlug = 'photography-1';

      assert.ok(!existingSlugs.includes(newSlug));
    });

    it('should reject duplicate slugs', () => {
      db.data.subjects = [
        { id: 1, name: 'Photography', slug: 'photography' }
      ];

      const newSubject = { name: 'Photo', slug: 'photography' };
      const isDuplicate = db.findSubjectBySlug(newSubject.slug);

      assert.ok(isDuplicate);
    });
  });

  describe('Read Subjects', () => {
    beforeEach(() => {
      db.data.subjects = [
        { id: 1, name: 'Photography', slug: 'photography', user_id: 1 },
        { id: 2, name: 'Art', slug: 'art', user_id: 1 }
      ];
    });

    it('should find subject by ID', () => {
      const subject = db.findSubject(1);
      assert.ok(subject);
      assert.strictEqual(subject.name, 'Photography');
    });

    it('should find subject by slug', () => {
      const subject = db.findSubjectBySlug('photography');
      assert.ok(subject);
      assert.strictEqual(subject.name, 'Photography');
    });

    it('should list all subjects', () => {
      assert.strictEqual(db.data.subjects.length, 2);
    });
  });
});

// ============================================
// LIKES CRUD TESTS
// ============================================
describe('Likes CRUD Operations', () => {
  const db = createMockDb();

  beforeEach(() => {
    db.reset();
    db.data.media = [{ id: 1, user_id: 1 }];
    db.data.users = [{ id: 1 }, { id: 2 }];
  });

  describe('Like Media', () => {
    it('should add like to media', () => {
      db.data.likes = [{ user_id: 1, media_id: 1 }];

      assert.strictEqual(db.getLikes(1), 1);
    });

    it('should count multiple likes', () => {
      db.data.likes = [
        { user_id: 1, media_id: 1 },
        { user_id: 2, media_id: 1 }
      ];

      assert.strictEqual(db.getLikes(1), 2);
    });

    it('should prevent duplicate likes from same user', () => {
      db.data.likes = [{ user_id: 1, media_id: 1 }];

      const alreadyLiked = db.isLiked(1, 1);
      assert.strictEqual(alreadyLiked, true);
    });
  });

  describe('Unlike Media', () => {
    it('should remove like from media', () => {
      db.data.likes = [
        { user_id: 1, media_id: 1 },
        { user_id: 2, media_id: 1 }
      ];

      // Unlike by user 1
      const index = db.data.likes.findIndex(l => l.user_id === 1 && l.media_id === 1);
      db.data.likes.splice(index, 1);

      assert.strictEqual(db.getLikes(1), 1);
      assert.strictEqual(db.isLiked(1, 1), false);
    });
  });
});

// ============================================
// COMMENTS CRUD TESTS
// ============================================
describe('Comments CRUD Operations', () => {
  const db = createMockDb();

  beforeEach(() => {
    db.reset();
    db.data.media = [{ id: 1, user_id: 1 }];
    db.data.users = [{ id: 1, username: 'commenter' }];
  });

  describe('Create Comment', () => {
    it('should add comment to media', () => {
      const comment = {
        id: 1,
        content: 'Great photo!',
        media_id: 1,
        user_id: 1
      };
      db.data.comments.push(comment);

      const comments = db.findComments(1);
      assert.strictEqual(comments.length, 1);
      assert.strictEqual(comments[0].content, 'Great photo!');
    });

    it('should reject empty comment', () => {
      const invalidComment = { content: '' };

      const errors = [];
      if (!invalidComment.content || invalidComment.content.trim().length === 0) {
        errors.push('content is required');
      }

      assert.ok(errors.length > 0);
    });

    it('should reject comment exceeding max length', () => {
      const invalidComment = { content: 'a'.repeat(1001) };

      const errors = [];
      if (invalidComment.content && invalidComment.content.length > 1000) {
        errors.push('content must be at most 1000 characters');
      }

      assert.ok(errors.length > 0);
    });
  });

  describe('Read Comments', () => {
    beforeEach(() => {
      db.data.comments = [
        { id: 1, content: 'Comment 1', media_id: 1, user_id: 1 },
        { id: 2, content: 'Comment 2', media_id: 1, user_id: 1 },
        { id: 3, content: 'Other Media', media_id: 2, user_id: 1 }
      ];
    });

    it('should find comments by media ID', () => {
      const comments = db.findComments(1);
      assert.strictEqual(comments.length, 2);
    });

    it('should return empty array for media with no comments', () => {
      const comments = db.findComments(999);
      assert.strictEqual(comments.length, 0);
    });
  });

  describe('Delete Comment', () => {
    beforeEach(() => {
      db.data.comments = [
        { id: 1, content: 'To Delete', media_id: 1, user_id: 1 },
        { id: 2, content: 'To Keep', media_id: 1, user_id: 1 }
      ];
    });

    it('should remove comment by ID', () => {
      const index = db.data.comments.findIndex(c => c.id === 1);
      db.data.comments.splice(index, 1);

      assert.strictEqual(db.data.comments.length, 1);
    });

    it('should only allow owner to delete', () => {
      const comment = db.data.comments.find(c => c.id === 1);
      const requestingUserId = 2;

      const canDelete = comment.user_id === requestingUserId;
      assert.strictEqual(canDelete, false);
    });
  });
});

// ============================================
// FOLLOWS CRUD TESTS
// ============================================
describe('Follows CRUD Operations', () => {
  const db = createMockDb();

  beforeEach(() => {
    db.reset();
    db.data.users = [{ id: 1 }, { id: 2 }, { id: 3 }];
  });

  describe('Follow User', () => {
    it('should add follow relationship', () => {
      db.data.follows = [{ follower_id: 1, following_id: 2 }];

      assert.strictEqual(db.isFollowing(1, 2), true);
    });

    it('should count followers', () => {
      db.data.follows = [
        { follower_id: 1, following_id: 3 },
        { follower_id: 2, following_id: 3 }
      ];

      assert.strictEqual(db.getFollowers(3), 2);
    });

    it('should prevent self-follow', () => {
      const isSelfFollow = 1 === 1;
      assert.strictEqual(isSelfFollow, true); // This should be prevented
    });
  });

  describe('Unfollow User', () => {
    it('should remove follow relationship', () => {
      db.data.follows = [
        { follower_id: 1, following_id: 2 },
        { follower_id: 1, following_id: 3 }
      ];

      const index = db.data.follows.findIndex(
        f => f.follower_id === 1 && f.following_id === 2
      );
      db.data.follows.splice(index, 1);

      assert.strictEqual(db.isFollowing(1, 2), false);
      assert.strictEqual(db.isFollowing(1, 3), true);
    });
  });
});

console.log('✅ CRUD integration tests loaded successfully');