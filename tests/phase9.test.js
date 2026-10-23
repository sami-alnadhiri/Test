import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Cache, hashUrl } from '../src/store/cache.js';
import {
  matchesEpisode, pickStream, scoreStream, buildTitleId, jobForTitle,
} from '../src/addon/prepare.js';

test('matchesEpisode: right episode, wrong episode, no marker, other formats', () => {
  assert.equal(matchesEpisode('Show S01E02 1080p', 'tt1:1:2'), true);
  assert.equal(matchesEpisode('Show S01E03 1080p', 'tt1:1:2'), false);
  assert.equal(matchesEpisode('Show S01E12 1080p', 'tt1:1:2'), false);
  assert.equal(matchesEpisode('Show 1080p x264 pack', 'tt1:1:2'), true);
  assert.equal(matchesEpisode('Show 1x02 720p', 'tt1:1:2'), true);
  assert.equal(matchesEpisode('Show 1920x1080', 'tt1:1:2'), true);
  assert.equal(matchesEpisode('anything', 'tt1'), true);
});

test('pickStream with an episode id skips files for other episodes', () => {
  const other = { name: 'p', title: 'Pack S01E05 1080p x264 \u{1F4BE} 1 GB', url: 'http://p/1' };
  const good = { name: 'g', title: 'Show S01E02 1080p WEB h264 \u{1F4BE} 2 GB', url: 'http://p/2' };
  assert.equal(pickStream([other, good], 6, 'tt1:1:2').url, 'http://p/2');
  assert.equal(pickStream([other], 6, 'tt1:1:2'), null);
  assert.equal(pickStream([other, good], 6).url, 'http://p/1');
});

test('unknown size scores lower than a known small size', () => {
  const unknown = { name: 'a', title: '1080p x264', url: 'http://a/1' };
  const known = { name: 'a', title: '1080p x264 \u{1F4BE} 1 GB', url: 'http://a/2' };
  assert.ok(scoreStream(unknown) < scoreStream(known));
});

test('buildTitleId: a season with no episode means the whole season', () => {
  assert.deepEqual(buildTitleId({ imdb: 'tt0944947', season: '1', episode: '' }), { type: 'season', imdb: 'tt0944947', season: 1 });
  assert.deepEqual(buildTitleId({ imdb: 'tt0944947', season: '1', episode: '3' }), { type: 'series', id: 'tt0944947:1:3' });
  assert.deepEqual(buildTitleId({ imdb: 'tt0111161' }), { type: 'movie', id: 'tt0111161' });
});

test('jobForTitle finds a running job but not a failed one', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg9-'));
  try {
    const cache = await new Cache(path.join(tmp, 'c')).init();
    const h = hashUrl('http://x/1.mp4');
    await cache.createJob(h, { title: 't', titleId: 'tt1:1:2' });
    assert.equal(jobForTitle(cache, 'tt1:1:2').hash, h);
    assert.equal(jobForTitle(cache, 'tt1:1:3'), null);
    await cache.updateJob(h, { state: 'failed' });
    assert.equal(jobForTitle(cache, 'tt1:1:2'), null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});