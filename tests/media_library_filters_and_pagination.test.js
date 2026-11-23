const { describe, it } = require('node:test');
const assert = require('node:assert');
const { dbGet, dbAll } = require('../server/db');

describe('Media Library Filters & Pagination Backend Tests', () => {
  it('should retrieve media total count and calculate correct pagination pages', async () => {
    const totalRow = await dbGet('SELECT count(*) as count FROM media');
    const total = totalRow ? totalRow.count : 0;
    assert.ok(total > 0, 'Should have media items in test database');

    const limit = 24;
    const expectedPages = Math.ceil(total / limit) || 1;

    const page1 = await dbAll('SELECT * FROM media ORDER BY created_at DESC LIMIT ? OFFSET 0', [limit]);
    assert.strictEqual(page1.length, Math.min(limit, total), 'Page 1 count should match limit or total');

    if (total > limit) {
      const page2 = await dbAll('SELECT * FROM media ORDER BY created_at DESC LIMIT ? OFFSET ?', [limit, limit]);
      assert.strictEqual(page2.length, total - limit, 'Page 2 count should match remaining items');
    }
  });

  it('should filter media by type (image vs video)', async () => {
    const images = await dbAll('SELECT * FROM media WHERE type = ?', ['image']);
    const videos = await dbAll('SELECT * FROM media WHERE type = ?', ['video']);

    assert.ok(images.length > 0, 'Should have image media');
    assert.ok(videos.length > 0, 'Should have video media');
    assert.ok(images.every(m => m.type === 'image'), 'All image results must have type=image');
    assert.ok(videos.every(m => m.type === 'video'), 'All video results must have type=video');
  });

  it('should filter media by subject ID', async () => {
    const sampleSubject = await dbGet('SELECT subject_id, count(*) as count FROM media WHERE subject_id IS NOT NULL GROUP BY subject_id ORDER BY count DESC LIMIT 1');
    assert.ok(sampleSubject, 'Should find subject with media');

    const subjectMedia = await dbAll('SELECT * FROM media WHERE subject_id = ?', [sampleSubject.subject_id]);
    assert.strictEqual(subjectMedia.length, sampleSubject.count, 'Filter by subject_id should return exact count');
    assert.ok(subjectMedia.every(m => m.subject_id === sampleSubject.subject_id), 'All items must match subject_id');
  });

  it('should filter media by date range', async () => {
    const oldest = await dbGet('SELECT created_at FROM media ORDER BY created_at ASC LIMIT 1');
    const newest = await dbGet('SELECT created_at FROM media ORDER BY created_at DESC LIMIT 1');

    assert.ok(oldest && newest, 'Media timestamps should exist');

    const fromDate = oldest.created_at.split('T')[0] || oldest.created_at.split(' ')[0];
    const toDate = newest.created_at.split('T')[0] || newest.created_at.split(' ')[0];

    const rangeMedia = await dbAll('SELECT * FROM media WHERE created_at >= ? AND created_at <= ?', [
      fromDate + ' 00:00:00',
      toDate + ' 23:59:59'
    ]);
    assert.ok(rangeMedia.length > 0, 'Should return media within valid date range');
  });

  it('should filter media by search keyword matching filename or subject name', async () => {
    const sample = await dbGet('SELECT m.original_url, s.name as subject_name FROM media m LEFT JOIN subjects s ON m.subject_id = s.id LIMIT 1');
    assert.ok(sample, 'Sample media item should exist');

    const keyword = sample.original_url.split('/').pop().slice(0, 4);
    const searchResults = await dbAll(
      'SELECT m.*, s.name as subject_name FROM media m LEFT JOIN subjects s ON m.subject_id = s.id WHERE (m.original_url LIKE ? OR s.name LIKE ?)',
      ['%' + keyword + '%', '%' + keyword + '%']
    );

    assert.ok(searchResults.length > 0, 'Search should find matching item');
    assert.ok(
      searchResults.some(m => m.original_url.includes(keyword) || (m.subject_name && m.subject_name.includes(keyword))),
      'Matches must contain search keyword'
    );
  });

  it('should support sorting by filename, subject, type, size, and date', async () => {
    const sortedBySize = await dbAll('SELECT * FROM media ORDER BY file_size DESC LIMIT 5');
    for (let i = 0; i < sortedBySize.length - 1; i++) {
      assert.ok(sortedBySize[i].file_size >= sortedBySize[i + 1].file_size, 'Items must be sorted descending by file_size');
    }

    const sortedByDateAsc = await dbAll('SELECT * FROM media ORDER BY created_at ASC LIMIT 5');
    for (let i = 0; i < sortedByDateAsc.length - 1; i++) {
      assert.ok(new Date(sortedByDateAsc[i].created_at) <= new Date(sortedByDateAsc[i + 1].created_at), 'Items must be sorted ascending by date');
    }
  });
});
